import Foundation
import Observation

/// The coach chat screen (#86): the thread, sending a message and showing the coach's reply with a card per change,
/// undoing a change and deleting the history. A turn is synchronous on the server, so the message being sent shows as
/// pending until the reply is in. After a reply with changes and after an undo, `changed` runs, e.g. to sync the
/// diary on this device.
@MainActor @Observable public final class CoachChatModel {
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
        /// The undo didn't happen: something the change touched was changed since.
        case changeConflict
    }

    /// The requests on the current session.
    public struct Requests: Sendable {
        let thread: @MainActor () async throws -> CoachThread
        let send: @MainActor (String) async throws -> (message: CoachMessage, reply: CoachMessage)
        let undo: @MainActor (UUID) async throws -> CoachCard?
        let deleteHistory: @MainActor () async throws -> Void

        public init(
            thread: @escaping @MainActor () async throws -> CoachThread,
            send: @escaping @MainActor (String) async throws -> (message: CoachMessage, reply: CoachMessage),
            undo: @escaping @MainActor (UUID) async throws -> CoachCard?,
            deleteHistory: @escaping @MainActor () async throws -> Void
        ) {
            self.thread = thread
            self.send = send
            self.undo = undo
            self.deleteHistory = deleteHistory
        }

        /// Binds every request to `session` so a model kept alive across a direct account switch cannot issue
        /// requests or apply results under the replacement account.
        @MainActor public func bound(to session: UUID, isActive: @escaping @MainActor (UUID) -> Bool) -> Self {
            @MainActor func run<Value>(_ work: () async throws -> Value) async throws -> Value {
                guard isActive(session) else { throw CancellationError() }
                let value = try await work()
                guard isActive(session) else { throw CancellationError() }
                return value
            }
            let base = self
            return Self(
                thread: { try await run { try await base.thread() } },
                send: { text in try await run { try await base.send(text) } },
                undo: { id in try await run { try await base.undo(id) } },
                deleteHistory: { try await run { try await base.deleteHistory() } })
        }
    }

    public private(set) var state = State.loading
    public private(set) var availability = CoachAvailability.available
    /// Whether the coach may use the diary, recipes and dishes (the AI nutrition consent).
    public private(set) var nutrition = false
    /// Oldest first.
    public private(set) var messages: [CoachMessage] = []
    /// The message on its way, shown until the reply is in.
    public private(set) var pending: String?
    /// The changes being undone.
    public private(set) var undoing: Set<UUID> = []
    public private(set) var notice: Notice?
    /// The history was deleted on this screen and nothing new was read or written since: in
    /// `.healthConsentRequired` there is nothing left to delete. Reset by a load that read the thread and by a send.
    public private(set) var cleared = false
    @ObservationIgnored private let requests: Requests
    @ObservationIgnored private let changed: @MainActor () async -> Void

    public init(requests: Requests, changed: @escaping @MainActor () async -> Void = {}) {
        self.requests = requests
        self.changed = changed
    }

    /// Whether the history can be deleted: there is some, or it can't be read for the missing health-data consent
    /// (deleting needs no consent).
    public var canDeleteHistory: Bool {
        switch state {
        case .loaded: !messages.isEmpty
        case .healthConsentRequired: !cleared
        case .loading, .failed: false
        }
    }

    /// Whether a message can be sent now.
    public var canSend: Bool {
        state == .loaded && availability == .available && pending == nil
    }

    public func load() async {
        if state != .loaded { state = .loading }
        do {
            show(try await requests.thread())
        } catch {
            guard !isCancellation(error) else { return }
            let problem = error as? CoachProblem ?? .unavailable
            if problem == .healthConsentRequired {
                state = .healthConsentRequired
            } else if state != .loaded {
                state = .failed
            } else {
                notice = .requestFailed
            }
        }
    }

    /// Sends `text` and adds it and the reply to the thread. False if it wasn't sent, so the input keeps it.
    @discardableResult public func send(_ text: String) async -> Bool {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canSend, !text.isEmpty else { return false }
        notice = nil
        pending = text
        defer { pending = nil }
        do {
            let (message, reply) = try await requests.send(text)
            messages.append(contentsOf: [message, reply])
            cleared = false
            if !reply.cards.isEmpty { await changed() }
            return true
        } catch {
            guard !isCancellation(error) else { return false }
            fail(error as? CoachProblem ?? .unavailable)
            return false
        }
    }

    /// Undoes the change behind a card; the card shows it as undone.
    public func undo(_ id: UUID) async {
        guard !undoing.contains(id) else { return }
        notice = nil
        undoing.insert(id)
        defer { undoing.remove(id) }
        do {
            let card = try await requests.undo(id)
            markUndone(id, at: card?.undoneAt ?? .now)
            await changed()
        } catch {
            guard !isCancellation(error) else { return }
            fail(error as? CoachProblem ?? .unavailable)
        }
    }

    /// Deletes the whole history; the changes the coach made stay.
    public func deleteHistory() async {
        notice = nil
        do {
            try await requests.deleteHistory()
            messages = []
            cleared = true
        } catch {
            guard !isCancellation(error) else { return }
            fail(error as? CoachProblem ?? .unavailable)
        }
    }

    private func show(_ thread: CoachThread) {
        cleared = false
        state = .loaded
        availability = thread.availability
        nutrition = thread.nutrition
        messages = thread.messages
    }

    private func markUndone(_ id: UUID, at date: Date) {
        for message in messages.indices {
            for card in messages[message].cards.indices where messages[message].cards[card].id == id {
                messages[message].cards[card].undoneAt = date
            }
        }
    }

    private func fail(_ problem: CoachProblem) {
        switch problem {
        case .quotaExceeded: notice = .quotaExceeded
        case .consentRequired: availability = .consentRequired
        case .notConfigured: availability = .notConfigured
        case .healthConsentRequired: state = .healthConsentRequired
        case .changeConflict: notice = .changeConflict
        case .unavailable, .notFound: notice = .requestFailed
        }
    }

    private func isCancellation(_ error: any Error) -> Bool {
        Task.isCancelled || error is CancellationError
    }
}
