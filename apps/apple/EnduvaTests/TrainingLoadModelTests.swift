import EnduvaKit
import Foundation
import Testing

@testable import Enduva

/// `TrainingLoadModel` reloads after an activity sync and stops polling with the screen that runs it.
@MainActor struct TrainingLoadModelTests {
    @Test func aFinishedActivitySyncLoadsTheCachedSeriesAgain() async {
        let model = TrainingLoadModel()
        var fetches = 0
        let fetch: TrainingLoadModel.Fetch = {
            fetches += 1
            return fetches == 1 ? empty : TrainingLoadSnapshot(days: empty.days, pending: true, methods: [])
        }
        await model.loadIfStale(activitySyncs: 0, fetch)
        await model.loadIfStale(activitySyncs: 0, fetch)
        #expect(fetches == 1 && model.state == .loaded(empty))

        await model.loadIfStale(activitySyncs: 1, fetch)
        #expect(fetches == 2)
        #expect(model.state == .loaded(TrainingLoadSnapshot(days: empty.days, pending: true, methods: [])))
    }

    @Test func aLoadCancelledDuringTheFetchKeepsWhatIsShown() async {
        let model = TrainingLoadModel()
        await model.load { empty }
        await model.load {
            withUnsafeCurrentTask { $0?.cancel() }
            return TrainingLoadSnapshot(days: empty.days, pending: true, methods: [])
        }
        #expect(model.state == .loaded(empty))
    }

    @Test func pollingStopsWhenItsTaskIsCancelled() async {
        let model = TrainingLoadModel()
        let pending = TrainingLoadSnapshot(days: empty.days, pending: true, methods: [])
        var fetches = 0
        let fetch: TrainingLoadModel.Fetch = {
            fetches += 1
            return pending
        }
        await model.load(fetch)
        let poll = Task { await model.pollWhilePending(fetch) }
        poll.cancel()
        await poll.value
        #expect(fetches == 1)
    }
}

private let empty = TrainingLoadSnapshot(
    days: [TrainingLoadDay(date: Date(timeIntervalSince1970: 0), load: 0, ctl: 0, atl: 0, tsb: 0)], pending: false,
    methods: [])
