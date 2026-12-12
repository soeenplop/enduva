import EnduvaKit
import Observation

/// The Training tab's training load, shared by the card and its detail. Loads the year once and again after each
/// activity sync; while the server is recomputing (`pending`) it reloads every few seconds, keeping the last series on
/// screen. The work runs in the visible screen's `.task`, so it stops when the screen goes away.
@MainActor @Observable final class TrainingLoadModel {
    enum State: Equatable {
        case loading
        case loaded(TrainingLoadSnapshot)
        case failed
        /// No active `health_data` consent: the server hides the training load.
        case consentRequired
    }

    typealias Fetch = @MainActor () async throws -> TrainingLoadSnapshot

    private(set) var state = State.loading
    /// The activity sync the series was last loaded for (`HealthSyncController.activitySyncs`).
    @ObservationIgnored private var loadedSync: Int?

    /// The card's work while it is visible: loads when nothing is here yet or activities were synced since the last
    /// load, then polls while the server is recomputing.
    func run(activitySyncs: Int, _ fetch: @escaping Fetch) async {
        await loadIfStale(activitySyncs: activitySyncs, fetch)
        await pollWhilePending(fetch)
    }

    /// Loads when nothing is here yet, the last load failed or activities were synced since it.
    func loadIfStale(activitySyncs: Int, _ fetch: @escaping Fetch) async {
        guard state == .loading || state == .failed || state == .consentRequired || loadedSync != activitySyncs
        else { return }
        loadedSync = activitySyncs
        await load(fetch)
    }

    /// Reloads every few seconds while the series is `pending`, until the calling task is cancelled.
    func pollWhilePending(_ fetch: @escaping Fetch) async {
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled, case .loaded(let snapshot) = state, snapshot.pending else { continue }
            await load(fetch)
        }
    }

    /// Loads the series; a cancelled load (the view left, or the session ended) keeps what is shown.
    func load(_ fetch: @escaping Fetch) async {
        if state == .failed { state = .loading }
        do {
            let snapshot = try await fetch()
            guard !Task.isCancelled else { return }
            state = .loaded(snapshot)
        } catch let error as TrainingLoadUnavailable where error.consentRequired {
            if !Task.isCancelled { state = .consentRequired }
        } catch {
            if !(Task.isCancelled || error is CancellationError) { state = .failed }
        }
    }
}
