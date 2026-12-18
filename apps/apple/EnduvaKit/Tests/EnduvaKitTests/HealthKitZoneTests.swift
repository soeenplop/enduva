import Testing

@testable import EnduvaKit

@Suite struct HealthKitZoneTests {
    private let zones: [Double] = [110, 135, 150, 175]

    @Test func validatesFiveZoneConfiguration() {
        #expect(HeartRateZoneSync.boundaries([nil, 110, 135, 150, 175]) == zones)
        #expect(HeartRateZoneSync.boundaries([0, 110, nil, 150, 175]) == nil)
        #expect(HeartRateZoneSync.boundaries([0, 110, 150, 150, 175]) == nil)
        #expect(HeartRateZoneSync.boundaries([0, 110, 135, 150, 251]) == nil)
        #expect(HeartRateZoneSync.boundaries([110, 135, 150, 175]) == nil)
    }

    @Test func syncRespectsDatedManualOverridesAndDeduplicates() async throws {
        let today = "2026-12-18"
        var snapshot = ThresholdsSnapshot(
            date: today,
            overrides: [
                .init(validFrom: "2026-12-19", hrZoneBoundaries: zones)
            ])
        var uploads = 0
        func sync() async throws {
            try await HeartRateZoneSync.refresh(
                read: { zones }, load: { .ok(snapshot) }, check: {},
                save: { date, values in
                    #expect(date == today)
                    #expect(values == zones)
                    uploads += 1
                })
        }
        try await sync()
        #expect(uploads == 1)
        snapshot.hrZoneBoundaries = zones
        try await sync()
        snapshot.hrZoneBoundaries = [120, 140, 160, 180]
        snapshot.overrides[0].validFrom = today
        try await sync()
        #expect(uploads == 1)
    }

    @Test func revokedConsentDuringLoadBlocksUpload() async {
        var consent = true
        await #expect(throws: HealthKitImportError.consentRequired) {
            try await HeartRateZoneSync.refresh(
                read: { zones },
                load: {
                    consent = false
                    return .ok(.init(date: "2026-12-18"))
                },
                check: { if !consent { throw HealthKitImportError.consentRequired } },
                save: { _, _ in Issue.record("Uploaded after consent withdrawal") })
        }
    }
}
