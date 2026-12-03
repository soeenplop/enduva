import EnduvaKit
import Observation

/// The Training tab's training load, shared by the card and its detail. Loads the year once; while the server is
/// recomputing (`pending`) it reloads every few seconds, keeping the last series on screen.
@MainActor @Observable final class TrainingLoadModel {
    enum State: Equatable {
        case loading
        case loaded(TrainingLoadSnapshot)
        case failed
    }

    typealias Fetch = @MainActor () async throws -> TrainingLoadSnapshot

    private(set) var state = State.loading
    @ObservationIgnored private var poll: Task<Void, Never>?

    /// Loads unless a series is already here.
    func loadIfNeeded(_ fetch: @escaping Fetch) async {
        guard case .loading = state else { return }
        await load(fetch)
    }

    /// Loads the series; a cancelled load (the view left, or the session ended) keeps what is shown.
    func load(_ fetch: @escaping Fetch) async {
        poll?.cancel()
        await fetchOnce(fetch)
    }

    private func fetchOnce(_ fetch: @escaping Fetch) async {
        if state == .failed { state = .loading }
        do {
            let snapshot = try await fetch()
            state = .loaded(snapshot)
            if snapshot.pending { schedulePoll(fetch) }
        } catch {
            if !(Task.isCancelled || error is CancellationError) { state = .failed }
        }
    }

    private func schedulePoll(_ fetch: @escaping Fetch) {
        poll = Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled else { return }
            await self?.fetchOnce(fetch)
        }
    }
}
