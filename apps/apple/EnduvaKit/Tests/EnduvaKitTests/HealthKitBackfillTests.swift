import Foundation
import Testing

@testable import EnduvaKit

/// The one-time backfill of workout types added to the import (issue #645): other sports an earlier version skipped.
@Suite struct HealthKitBackfillTests {
    private let baseNow = Date(timeIntervalSince1970: 1_800_050_000)

    private func workout(_ kind: HealthKitSportKind, hoursAgo: Double) -> HealthKitWorkoutRecord {
        let start = baseNow.addingTimeInterval(-hoursAgo * 3600)
        return HealthKitWorkoutRecord(
            id: UUID(), sportKind: kind, isIndoor: false, startedAt: start, endedAt: start.addingTimeInterval(5400),
            activeDurationS: 5400, timeZoneIdentifier: "Europe/Berlin", totalDistanceM: nil, totalEnergyKcal: 700,
            deviceName: "Apple Watch")
    }

    @Test func importsSkippedOtherSportsOnceWithoutDuplicates() async throws {
        let stateStore = InMemoryHealthKitImportStateStore()
        let store = MockHealthKitStore(authState: .requested)
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: FakeSyncServer(),
            now: { self.baseNow })
        let importer = HealthKitImporter(
            healthStore: store, syncEngine: engine, streamTransport: MockActivityStreamTransport(),
            stateStore: stateStore, hasHealthDataConsent: { true }, now: { self.baseNow })

        await store.addWorkout(workout(.running, hoursAgo: 72))
        #expect(await importer.catchUp().importedCount == 1)

        // An earlier app version saw these workouts and skipped them: its anchor is past them, its state has no
        // workout types version.
        await store.addWorkout(workout(.other("padel"), hoursAgo: 48))
        await store.addWorkout(workout(.strength, hoursAgo: 24))
        var legacy = try stateStore.load()
        legacy.workoutAnchorData = try await store.anchoredWorkouts(anchor: legacy.workoutAnchorData, limit: 50)
            .newAnchorData
        legacy.workoutTypesVersion = 0
        try stateStore.save(legacy)

        let backfill = await importer.catchUp()
        #expect(backfill.status == .completed && backfill.importedCount == 1)
        let activities = try await engine.items(ActivityEntity.self).map(\.payload)
        #expect(activities.map(\.sport).sorted { $0.rawValue < $1.rawValue } == [.other, .run])
        #expect(activities.first { $0.sport == .other }?.subType == "padel")
        let state = try stateStore.load()
        #expect(state.workoutTypesVersion == HealthKitImportState.currentWorkoutTypesVersion)
        #expect(state.backfillAnchorData == nil)

        // Done once: a later pass reads no workouts again and imports nothing.
        let calls = await store.anchoredWorkoutsCallCount
        let next = await importer.catchUp()
        #expect(next.importedCount == 0 && next.updatedCount == 0)
        #expect(await store.anchoredWorkoutsCallCount == calls + 1)
        #expect(try await engine.items(ActivityEntity.self).count == 2)
    }

    @Test func aNewImportNeedsNoBackfill() {
        #expect(HealthKitImportState().workoutTypesVersion == HealthKitImportState.currentWorkoutTypesVersion)
        let legacy = try? JSONDecoder().decode(HealthKitImportState.self, from: Data("{}".utf8))
        #expect(legacy?.workoutTypesVersion == 0)
    }
}
