import EnduvaKit
import Foundation
import Testing

@testable import Enduva

/// `TrainingLoadModel` reloads after an activity sync and stops polling with the screen that runs it.
@MainActor struct TrainingLoadModelTests {
    @Test func pendingReloadsUntilTheServerFinishes() async {
        let model = TrainingLoadModel()
        var fetches = 0
        let fetch: TrainingLoadModel.Fetch = {
            fetches += 1
            return fetches == 1 ? TrainingLoadSnapshot(days: [], pending: true, methods: []) : empty
        }
        await model.load(fetch)
        #expect(model.pending)
        await model.refreshIfNeeded(fetch)
        await model.refreshIfNeeded(fetch)
        #expect(fetches == 2 && model.state == .loaded(empty))
        #expect(model.homeState.value == empty)
    }

    @Test func returningToAnAlreadyLoadedScreenRefreshesImmediately() async {
        let model = TrainingLoadModel()
        await model.load { empty }
        let updated = TrainingLoadSnapshot(days: [], pending: false, methods: [])
        await model.run({ updated }, wait: { throw CancellationError() })
        #expect(model.state == .loaded(updated))
    }

    @Test func failedPostSyncRefreshRetriesEvenWhenTheLastSuccessIsRecent() async {
        let model = TrainingLoadModel()
        await model.load { empty }
        await model.load { throw TrainingLoadUnavailable() }
        #expect(model.state == .loaded(empty))

        let updated = TrainingLoadSnapshot(days: [], pending: false, methods: [])
        var retries = 0
        let fetch: TrainingLoadModel.Fetch = {
            retries += 1
            return updated
        }
        await model.refreshIfNeeded(fetch)
        #expect(model.state == .loaded(updated))
        await model.refreshIfNeeded(fetch)
        #expect(retries == 1)
    }

    @Test func aLateResponseCannotReplaceANewerRefresh() async {
        let model = TrainingLoadModel()
        await model.load {
            await model.load { empty }
            return TrainingLoadSnapshot(days: [], pending: true, methods: [])
        }
        #expect(model.state == .loaded(empty))
    }

    @Test func aConsentRefusalHidesThePreviousSnapshot() async {
        let model = TrainingLoadModel()
        await model.load { empty }
        await model.load { throw TrainingLoadUnavailable(consentRequired: true) }
        #expect(model.state == .consentRequired)
        #expect(model.homeState.value == nil)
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
        await model.run(fetch) {
            withUnsafeCurrentTask { $0?.cancel() }
        }
        #expect(fetches == 1)
    }
}

private let empty = TrainingLoadSnapshot(
    days: [TrainingLoadDay(date: Date(timeIntervalSince1970: 0), load: 0, ctl: 0, atl: 0, tsb: 0)], pending: false,
    methods: [])
