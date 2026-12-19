import EnduvaKit
import SwiftUI

/// Today, Training and its detail refresh on activation and after sync. Only the visible screen polls.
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
    @ObservationIgnored private var request = 0
    @ObservationIgnored private var loadedAt: Date?

    @ObservationIgnored private var retryNeeded = false

    var pending: Bool {
        if case .loaded(let snapshot) = state { snapshot.pending } else { false }
    }

    var homeState: HomeLoad<TrainingLoadSnapshot> {
        switch state {
        case .loading: .loading
        case .loaded(let snapshot): .loaded(snapshot)
        case .failed: .failed
        case .consentRequired: .consentRequired
        }
    }

    /// A new visible task always checks the server, including after a cancelled sync refresh.
    func run(_ fetch: @escaping Fetch, wait: () async throws -> Void = { try await Task.sleep(for: .seconds(5)) }) async
    {
        await load(fetch)

        while !Task.isCancelled {
            do { try await wait() } catch { return }
            await refreshIfNeeded(fetch)
        }
    }

    func refreshIfNeeded(_ fetch: Fetch) async {
        guard case .loaded = state, retryNeeded || pending || TodayOverview.needsReload(loadedAt: loadedAt, now: .now)
        else { return }
        await load(fetch)
    }

    /// An older response must never replace a newer snapshot or a consent refusal.
    func load(_ fetch: Fetch) async {
        guard !Task.isCancelled else { return }
        request += 1
        let current = request
        if state == .failed { state = .loading }
        do {
            let snapshot = try await fetch()
            guard !Task.isCancelled, current == request else { return }
            state = .loaded(snapshot)
            loadedAt = .now
            retryNeeded = false
        } catch {
            guard !Task.isCancelled, current == request, !(error is CancellationError) else { return }
            if (error as? TrainingLoadUnavailable)?.consentRequired == true {
                retryNeeded = false
                state = .consentRequired
            } else if case .loaded = state {
                // A failed post-sync fetch can precede the first pending response. Retry on the next visible tick.
                retryNeeded = true
            } else {
                state = .failed
            }
        }
    }
}

extension EnvironmentValues {
    /// Navigation destinations also receive syncs that complete while their parent list is hidden.
    @Entry var trainingLoadSyncs = 0
}

private struct LoadRefreshKey: Equatable {
    let active: Bool
    let syncs: Int
}

private struct TrainingLoadRefresh: ViewModifier {
    @Environment(\.scenePhase) private var phase
    let model: TrainingLoadModel
    @Environment(\.trainingLoadSyncs) private var syncs
    let fetch: TrainingLoadModel.Fetch?

    func body(content: Content) -> some View {
        let key = LoadRefreshKey(active: phase == .active && fetch != nil, syncs: syncs)
        content.task(id: key) {
            if key.active, let fetch { await model.run(fetch) }
        }
    }
}

extension View {
    func refreshingTrainingLoad(_ model: TrainingLoadModel, fetch: TrainingLoadModel.Fetch?) -> some View {
        modifier(TrainingLoadRefresh(model: model, fetch: fetch))
    }
}
