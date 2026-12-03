import Testing

@testable import EnduvaKit

/// A consent store that records each write and the HealthKit request in one log, and fails the purposes in `failing`.
@MainActor private final class RecordingStore: ConsentStore {
    var granted: Set<ConsentPurpose> = []
    var failing: Set<ConsentPurpose> = []
    var log: [String] = []

    func isGranted(_ purpose: ConsentPurpose) -> Bool { granted.contains(purpose) }
    func isKnown(_ purpose: ConsentPurpose) -> Bool { !failing.contains(purpose) }

    func set(_ purpose: ConsentPurpose, granted: Bool) async {
        log.append("\(granted ? "grant" : "withdraw") \(purpose.rawValue)")
        guard !failing.contains(purpose) else { return }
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
}
