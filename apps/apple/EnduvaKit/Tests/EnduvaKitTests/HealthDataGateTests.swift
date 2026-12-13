import Testing

@testable import EnduvaKit

/// The height is shown and edited only while the `health_data` consent is granted (#516), whatever a profile read
/// earlier still holds.
@Suite struct HealthDataGateTests {
    @Test func showsTheHeightOnlyWithTheConsent() {
        #expect(HealthDataGate.height(181.5, granted: true) == 181.5)
        #expect(HealthDataGate.height(181.5, granted: false) == nil)
        #expect(HealthDataGate.height(nil, granted: true) == nil)
    }

    @MainActor @Test func onboardingSendsNoHeightWithoutTheConsent() {
        let answers = OnboardingModel()
        answers.heightCm = 181.5
        #expect(answers.update(healthDataGranted: false).heightCm == nil)
        #expect(answers.update(healthDataGranted: true).heightCm == 181.5)
    }
}
