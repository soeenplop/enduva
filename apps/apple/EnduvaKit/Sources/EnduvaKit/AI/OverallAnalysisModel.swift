import Foundation
import Observation

/// The overall AI analysis screen: the version history, the version on screen (the newest by default) and generating a
/// new one. Every request (a load, opening a version, a poll, a generate) runs as the one current task: starting a new
/// one cancels the previous, so an older answer can never overwrite a newer one. While the version on screen is
/// pending, `run()` polls it; it stops with the view's task.
@MainActor @Observable public final class OverallAnalysisModel {
    public enum State: Equatable, Sendable {
        case loading
        case loaded
        case failed
        /// The health data consent isn't given, so there is nothing to read.
        case healthConsentRequired
    }

    /// What the last request ran into, shown until the next request.
    public enum Notice: Equatable, Sendable {
        case quotaExceeded
        case requestFailed
    }

    /// The requests on the current session.
    public struct Requests: Sendable {
        let history: @MainActor () async throws -> OverallAnalysisHistory
        let version: @MainActor (UUID) async throws -> OverallAnalysisVersion
        let generate: @MainActor () async throws -> OverallAnalysisVersion

        public init(
            history: @escaping @MainActor () async throws -> OverallAnalysisHistory,
            version: @escaping @MainActor (UUID) async throws -> OverallAnalysisVersion,
            generate: @escaping @MainActor () async throws -> OverallAnalysisVersion
        ) {
            self.history = history
            self.version = version
            self.generate = generate
        }

        /// Binds every overall-analysis request to `session` so an old model kept alive across a direct account
        /// switch cannot issue requests or apply results under the replacement account.
        @MainActor public func bound(to session: UUID, isActive: @escaping @MainActor (UUID) -> Bool) -> Self {
            @MainActor func run<Value>(_ work: () async throws -> Value) async throws -> Value {
                guard isActive(session) else { throw CancellationError() }
                let value = try await work()
                guard isActive(session) else { throw CancellationError() }
                return value
            }
            let base = self
            return Self(
                history: { try await run { try await base.history() } },
                version: { id in try await run { try await base.version(id) } },
                generate: { try await run { try await base.generate() } })
        }
    }

    public private(set) var state = State.loading
    public private(set) var availability = OverallAnalysisAvailability.available
    /// Newest first, without their output.
    public private(set) var versions: [OverallAnalysisVersion] = []
    /// The version on screen, with its output once it is ready and read; nil while there is none.
    public private(set) var shown: OverallAnalysisVersion?
    public private(set) var notice: Notice?
    /// How long `run()` waits between two polls of a pending version.
    @ObservationIgnored let pollInterval: Duration
    @ObservationIgnored private let requests: Requests
    @ObservationIgnored private var current: Task<Void, Never>?
    @ObservationIgnored private var poll: Task<Bool, Never>?

    public init(pollInterval: Duration = .seconds(4), requests: Requests) {
        self.pollInterval = pollInterval
        self.requests = requests
    }

    /// Whether a new version can be asked for: AI is available and no version is being written.
    public var canGenerate: Bool {
        availability == .available && !versions.contains { $0.status == .pending }
    }

    /// The screen's work while it is visible: loads, then polls any pending version in the history (even while the
    /// user is viewing an older version) until it settles.
    public func run() async {
        await load()
        while !Task.isCancelled {
            try? await Task.sleep(for: pollInterval)
            guard !Task.isCancelled, state == .loaded, let pendingId = pendingVersionId else { continue }
            await pollPending(pendingId)
        }
    }

    private var pendingVersionId: UUID? {
        versions.first { $0.status == .pending }?.id
    }

    /// Loads the history and the version on screen (kept if it is still there, else the newest). If the selected
    /// version disappears before its detail is read (e.g. another device generated a new version and removed a failed
    /// row), reloads history once and falls back to a surviving version.
    public func load() async {
        poll?.cancel()
        if state != .loaded { state = .loading }
        let keep = shown?.id
        let requests = requests
        await perform(
            { () async throws -> (OverallAnalysisHistory, OverallAnalysisVersion?) in
                let history = try await requests.history()
                guard let id = history.versions.first(where: { $0.id == keep })?.id ?? history.versions.first?.id
                else { return (history, nil) }
                do {
                    return (history, try await requests.version(id))
                } catch OverallAnalysisProblem.notFound {
                    let refreshed = try await requests.history()
                    guard let fallbackId = refreshed.versions.first?.id else { return (refreshed, nil) }
                    do {
                        return (refreshed, try await requests.version(fallbackId))
                    } catch OverallAnalysisProblem.notFound {
                        return (refreshed, nil)
                    }
                }
            },
            apply: { [weak self] in self?.show(history: $0.0, version: $0.1) },
            fail: { [weak self] in self?.loadFailed($0) })
    }

    /// Shows an older (or the newest) version.
    public func open(_ id: UUID) async {
        guard id != shown?.id || shown?.output == nil, let version = versions.first(where: { $0.id == id }) else {
            return
        }
        shown = version
        await fetchShownOrReload()
    }

    /// Reads the version on screen again, e.g. after opening it failed.
    public func retryShown() async {
        await fetchShownOrReload()
    }

    /// Asks for a new version (also the retry after a failed one) and shows it.
    public func generate() async {
        poll?.cancel()
        let requests = requests
        await perform(
            { try await requests.generate() },
            apply: { [weak self] in self?.add($0) },
            fail: { [weak self] in self?.requestFailed($0) })
    }

    /// Polls a pending history entry without displacing the user's current version selection or cancelling `open()`.
    private func pollPending(_ id: UUID) async {
        poll?.cancel()
        let requests = requests
        let task = Task { @MainActor [weak self] () -> Bool in
            do {
                let version = try await requests.version(id)
                guard !Task.isCancelled, let self, self.versions.contains(where: { $0.id == id }) else { return false }
                self.update(version)
                return false
            } catch {
                guard !(Task.isCancelled || error is CancellationError), let self else { return false }
                let problem = error as? OverallAnalysisProblem ?? .unavailable
                if problem == .healthConsentRequired {
                    self.state = .healthConsentRequired
                } else if problem == .notFound {
                    return true
                }
                return false
            }
        }
        poll = task
        let shouldReload = await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
        if poll == task { poll = nil }
        if shouldReload && !Task.isCancelled { await load() }
    }

    private func fetchShownOrReload() async {
        var missing = false
        await fetchShown { [weak self] problem in
            if problem == .notFound {
                missing = true
            } else {
                self?.requestFailed(problem)
            }
        }
        if missing && !Task.isCancelled { await load() }
    }

    private func fetchShown(fail: @escaping @MainActor (OverallAnalysisProblem) -> Void) async {
        guard let id = shown?.id else { return }
        let requests = requests
        await perform({ try await requests.version(id) }, apply: { [weak self] in self?.update($0) }, fail: fail)
    }

    /// Runs `request` as the current task, cancelling the one before; cancelling the caller cancels it too.
    private func perform<Value>(
        _ request: @escaping @MainActor () async throws -> Value, apply: @escaping @MainActor (Value) -> Void,
        fail: @escaping @MainActor (OverallAnalysisProblem) -> Void
    ) async {
        current?.cancel()
        notice = nil
        let task = Task { @MainActor in
            do {
                let value = try await request()
                guard !Task.isCancelled else { return }
                apply(value)
            } catch {
                guard !(Task.isCancelled || error is CancellationError) else { return }
                fail(error as? OverallAnalysisProblem ?? .unavailable)
            }
        }
        current = task
        await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
    }

    private func show(history: OverallAnalysisHistory, version: OverallAnalysisVersion?) {
        state = .loaded
        availability = history.availability
        versions = history.versions
        shown = version
    }

    /// A version read by id: its status goes into the list, and it replaces the one on screen if that is the same.
    private func update(_ version: OverallAnalysisVersion) {
        if let index = versions.firstIndex(where: { $0.id == version.id }) {
            versions[index].status = version.status
        }
        if shown?.id == version.id { shown = version }
    }

    /// A new version goes on top; the server removed the failed ones.
    private func add(_ version: OverallAnalysisVersion) {
        versions.removeAll { $0.id == version.id || $0.status == .failed }
        versions.insert(
            OverallAnalysisVersion(id: version.id, status: version.status, requestedAt: version.requestedAt), at: 0)
        shown = version
    }

    private func loadFailed(_ problem: OverallAnalysisProblem) {
        if problem == .healthConsentRequired {
            state = .healthConsentRequired
        } else if state != .loaded {
            state = .failed
        } else {
            requestFailed(problem)
        }
    }

    private func requestFailed(_ problem: OverallAnalysisProblem) {
        switch problem {
        case .quotaExceeded: notice = .quotaExceeded
        case .consentRequired: availability = .consentRequired
        case .notConfigured: availability = .notConfigured
        case .healthConsentRequired: state = .healthConsentRequired
        case .unavailable, .notFound: notice = .requestFailed
        }
    }
}
