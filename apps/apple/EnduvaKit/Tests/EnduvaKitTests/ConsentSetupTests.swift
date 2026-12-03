import Foundation
import Testing

@testable import EnduvaKit

/// A consent store that records each write and the HealthKit request in one log, and fails the purposes in `failing`.
/// Like `ConsentsModel`, a failed write (whose recovery read failed too) leaves the purpose unknown.
@MainActor private final class RecordingStore: ConsentStore {
    var granted: Set<ConsentPurpose> = []
    var failing: Set<ConsentPurpose> = []
    var unknown: Set<ConsentPurpose> = []
    var log: [String] = []
    var activeSession: UUID? = UUID()
    /// Runs after each write, e.g. to switch the session.
    var afterSet: () -> Void = {}

    func isGranted(_ purpose: ConsentPurpose) -> Bool { granted.contains(purpose) }
    func isKnown(_ purpose: ConsentPurpose) -> Bool { !unknown.contains(purpose) }

    func set(_ purpose: ConsentPurpose, granted: Bool) async {
        log.append("\(granted ? "grant" : "withdraw") \(purpose.rawValue)")
        defer { afterSet() }
        guard !failing.contains(purpose) else {
            self.granted.remove(purpose)
            unknown.insert(purpose)
            return
        }
        unknown.remove(purpose)
        if granted { self.granted.insert(purpose) } else { self.granted.remove(purpose) }
    }

    func setup() -> ConsentSetupModel {
        ConsentSetupModel(store: self, connectHealth: { [self] in log.append("healthKit") })
    }
}

@MainActor @Suite struct ConsentSetupTests {
    @Test func allowAllGivesEachPurposeThenRequestsHealthKit() async {
        let store = RecordingStore()
        #expect(await store.setup().allowAll())
        #expect(store.log == ["grant health_data", "grant ai_coach", "grant ai_nutrition", "healthKit"])
    }

    @Test func aSelectionWithoutHealthDataRequestsNoHealthKit() async {
        let store = RecordingStore()
        let setup = store.setup()
        setup.select(.ai_coach, true)
        #expect(await setup.continueWithSelection())
        #expect(store.log == ["grant ai_coach"] && store.granted == [.ai_coach])
    }

    @Test func aSelectionWithHealthDataRequestsHealthKitAfterItsGrant() async {
        let store = RecordingStore()
        let setup = store.setup()
        setup.select(.health_data, true)
        #expect(await setup.continueWithSelection())
        #expect(store.log == ["grant health_data", "healthKit"])
    }

    @Test func aFailedHealthDataGrantRequestsNoHealthKitAndIsReported() async {
        let store = RecordingStore()
        store.failing = [.health_data]
        let setup = store.setup()
        #expect(await setup.allowAll() == false)
        #expect(store.log == ["grant health_data", "grant ai_coach", "grant ai_nutrition"])
        #expect(setup.failed == [.health_data])
    }

    @Test func aFailedAIGrantIsReportedEvenThoughHealthKitFollowsTheHealthDataGrant() async {
        let store = RecordingStore()
        store.failing = [.ai_nutrition]
        let setup = store.setup()
        #expect(await setup.allowAll() == false)
        #expect(setup.failed == [.ai_nutrition] && store.log.last == "healthKit")
    }

    @Test func togglesShowTheGrantsAndOnlyChangesAreWritten() async {
        let store = RecordingStore()
        store.granted = [.health_data, .ai_coach]
        let setup = store.setup()
        #expect(setup.isSelected(.health_data) && setup.isSelected(.ai_coach) && !setup.isSelected(.ai_nutrition))
        setup.select(.ai_coach, false)
        #expect(await setup.continueWithSelection())
        #expect(store.log == ["withdraw ai_coach", "healthKit"])
    }

    @Test func connectingAppleHealthGivesTheMissingConsentFirst() async {
        let store = RecordingStore()
        #expect(await store.setup().connectAppleHealth())
        #expect(store.log == ["grant health_data", "healthKit"])
        store.log = []
        #expect(await store.setup().connectAppleHealth())
        #expect(store.log == ["healthKit"])
    }

    @Test func anUnknownStateAfterAFailedWithdrawalIsWrittenAgainUntilItSucceeds() async {
        let store = RecordingStore()
        store.granted = [.health_data, .ai_coach]
        store.failing = [.ai_coach]
        let setup = store.setup()
        setup.select(.ai_coach, false)
        #expect(await setup.continueWithSelection() == false)
        #expect(await setup.continueWithSelection() == false)
        #expect(setup.failed == [.ai_coach])
        store.failing = []
        #expect(await setup.continueWithSelection())
        #expect(store.log.filter { $0 == "withdraw ai_coach" }.count == 3 && setup.failed.isEmpty)
    }

    @Test func aSessionChangeStopsTheRunBeforeAnyFurtherRequestOrHealthKit() async {
        let store = RecordingStore()
        store.afterSet = { [store] in store.activeSession = UUID() }
        #expect(await store.setup().allowAll() == false)
        #expect(store.log == ["grant health_data"])
    }

    @Test func nothingIsWrittenWhenSignedOut() async {
        let store = RecordingStore()
        store.activeSession = nil
        #expect(await store.setup().allowAll() == false)
        #expect(store.log.isEmpty)
    }
}
