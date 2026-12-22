import Foundation
import Observation

/// The activity detail's AI analysis card. Every request (a load, a poll, a regenerate) runs as the one current task:
/// starting a new one cancels the previous, so an older answer can never overwrite a newer one. While the analysis is
/// pending the card's `run()` polls; it stops with the view's task.
@MainActor @Observable public final class ActivityAnalysisModel {
    public enum State: Equatable, Sendable {
        case loading
        case loaded(ActivityAnalysisStatus)
        case failed
    }

    /// What the last regenerate request ran into, shown next to the analysis until the next request.
    public enum Notice: Equatable, Sendable {
        case quotaExceeded
        case requestFailed
    }

    public typealias Request = @MainActor () async throws -> ActivityAnalysisStatus

    public private(set) var state = State.loading
    public private(set) var notice: Notice?
    /// How long `run()` waits between two polls of a pending analysis.
    @ObservationIgnored let pollInterval: Duration
    @ObservationIgnored private let fetch: Request
    @ObservationIgnored private let regenerateRequest: Request
    @ObservationIgnored private var current: Task<Void, Never>?

    public init(pollInterval: Duration = .seconds(4), fetch: @escaping Request, regenerate: @escaping Request) {
        self.pollInterval = pollInterval
        self.fetch = fetch
        self.regenerateRequest = regenerate
    }

    /// The card's work while it is visible: loads, then polls while the analysis is pending.
    public func run() async {
        await load()
        while !Task.isCancelled {
            try? await Task.sleep(for: pollInterval)
            guard !Task.isCancelled, state == .loaded(.pending) else { continue }
            await load()
        }
    }

    public func load() async {
        if state == .failed { state = .loading }
        await perform(fetch, isRegenerate: false)
    }

    /// Asks for a new analysis (also the retry after a failed one).
    public func regenerate() async {
        await perform(regenerateRequest, isRegenerate: true)
    }

    /// Runs `request` as the current task, cancelling the one before; cancelling the caller cancels it too.
    private func perform(_ request: @escaping Request, isRegenerate: Bool) async {
        current?.cancel()
        notice = nil
        let task = Task { @MainActor in
            do {
                let status = try await request()
                guard !Task.isCancelled else { return }
                state = .loaded(status)
            } catch {
                guard !(Task.isCancelled || error is CancellationError) else { return }
                apply(error as? ActivityAnalysisProblem ?? .unavailable, isRegenerate: isRegenerate)
            }
        }
        current = task
        await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
    }

    private func apply(_ problem: ActivityAnalysisProblem, isRegenerate: Bool) {
        switch problem {
        case .consentRequired: state = .loaded(.consentRequired)
        case .healthConsentRequired: state = .loaded(.healthConsentRequired)
        case .notConfigured: state = .loaded(.notConfigured)
        case .quotaExceeded: notice = .quotaExceeded
        case .unavailable:
            // A failed poll keeps the analysis on screen; a failed first load shows the retry.
            if isRegenerate {
                notice = .requestFailed
            } else if case .loaded = state {
                return
            } else {
                state = .failed
            }
        }
    }
}
