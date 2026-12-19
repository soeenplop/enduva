import Foundation
import Testing

@testable import EnduvaKit

private final class Flag: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Bool
    init(_ value: Bool) { self.value = value }
    var current: Bool { lock.withLock { value } }
    func set(_ newValue: Bool) { lock.withLock { value = newValue } }
}

private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0
    func next() -> Int {
        lock.withLock {
            value += 1; return value
        }
    }
}

/// The one-time backfill of workout types added to the import (issue #645): other sports an earlier version skipped.
@Suite struct HealthKitBackfillTests {
    private let baseNow = Date(timeIntervalSince1970: 1_800_050_000)

    private struct Fixture {
        let importer: HealthKitImporter
        let store: MockHealthKitStore
        let engine: SyncEngine
        let stateStore: InMemoryHealthKitImportStateStore
        let consent: Flag
        let streams: MockActivityStreamTransport
    }

    private func makeFixture(pageSize: Int = 50) throws -> Fixture {
        let stateStore = InMemoryHealthKitImportStateStore()
        let store = MockHealthKitStore(authState: .requested)
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: FakeSyncServer(),
            now: { self.baseNow })
        let consent = Flag(true)
        let streams = MockActivityStreamTransport()
        let importer = HealthKitImporter(
            healthStore: store, syncEngine: engine, streamTransport: streams,
            stateStore: stateStore, hasHealthDataConsent: { consent.current },
            options: HealthKitImportOptions(pageSize: pageSize), now: { self.baseNow })
        return Fixture(
            importer: importer, store: store, engine: engine, stateStore: stateStore, consent: consent, streams: streams
        )
    }

    private func workout(_ kind: HealthKitSportKind, hoursAgo: Double) -> HealthKitWorkoutRecord {
        let start = baseNow.addingTimeInterval(-hoursAgo * 3600)
        return HealthKitWorkoutRecord(
            id: UUID(), sportKind: kind, isIndoor: false, startedAt: start, endedAt: start.addingTimeInterval(5400),
            activeDurationS: 5400, timeZoneIdentifier: "Europe/Berlin", totalDistanceM: nil, totalEnergyKcal: 700,
            deviceName: "Apple Watch")
    }

    /// Imports a run, then adds `skipped` as an earlier app version saw them: its anchor is past them, its state has no
    /// workout types version.
    private func upgradeFromLegacy(_ fixture: Fixture, skipped: [HealthKitWorkoutRecord]) async throws {
        await fixture.store.addWorkout(workout(.running, hoursAgo: 400))
        #expect(await fixture.importer.catchUp().importedCount == 1)
        for record in skipped { await fixture.store.addWorkout(record) }
        var legacy = try fixture.stateStore.load()
        legacy.workoutAnchorData = try await fixture.store.anchoredWorkouts(
            anchor: legacy.workoutAnchorData, limit: 1000
        ).newAnchorData
        legacy.workoutTypesVersion = 0
        try fixture.stateStore.save(legacy)
    }

    @Test func importsSkippedOtherSportsOnceWithoutDuplicates() async throws {
        let fixture = try makeFixture()
        try await upgradeFromLegacy(
            fixture, skipped: [workout(.other("padel"), hoursAgo: 300), workout(.strength, hoursAgo: 200)])

        let backfill = await fixture.importer.catchUp()
        #expect(backfill.status == .completed && backfill.importedCount == 1)
        let activities = try await fixture.engine.items(ActivityEntity.self).map(\.payload)
        #expect(activities.map(\.sport).sorted { $0.rawValue < $1.rawValue } == [.other, .run])
        #expect(activities.first { $0.sport == .other }?.subType == "padel")
        let state = try fixture.stateStore.load()
        #expect(state.workoutTypesVersion == HealthKitImportState.currentWorkoutTypesVersion)
        #expect(state.backfillAnchorData == nil)

        // Done once: a later pass reads no workouts again and imports nothing.
        let calls = await fixture.store.anchoredWorkoutsCallCount
        let next = await fixture.importer.catchUp()
        #expect(next.importedCount == 0 && next.updatedCount == 0)
        #expect(await fixture.store.anchoredWorkoutsCallCount == calls + 1)
        #expect(try await fixture.engine.items(ActivityEntity.self).count == 2)
    }

    @Test func staysPendingWhileWorkoutReadAccessIsOff() async throws {
        let fixture = try makeFixture()
        try await upgradeFromLegacy(fixture, skipped: [workout(.other("tennis"), hoursAgo: 300)])

        // Read access off: HealthKit answers with empty pages, which prove nothing.
        await fixture.store.setWorkoutsHidden(true)
        #expect(await fixture.importer.catchUp().status == .completed)
        #expect(try fixture.stateStore.load().workoutTypesVersion == 0)
        #expect(try fixture.stateStore.load().backfillAnchorData == nil)

        await fixture.store.setWorkoutsHidden(false)
        #expect(await fixture.importer.catchUp().importedCount == 1)
        let state = try fixture.stateStore.load()
        #expect(state.workoutTypesVersion == HealthKitImportState.currentWorkoutTypesVersion)
    }

    @Test func staysPendingWhileOnlyEnduvasOwnWorkoutsAreVisible() async throws {
        let fixture = try makeFixture()
        let own = workout(.running, hoursAgo: 350)
        try await upgradeFromLegacy(
            fixture,
            skipped: [
                HealthKitWorkoutRecord(
                    id: own.id, sportKind: own.sportKind, isIndoor: false, startedAt: own.startedAt,
                    endedAt: own.endedAt, activeDurationS: own.activeDurationS, timeZoneIdentifier: "Europe/Berlin",
                    totalDistanceM: nil, totalEnergyKcal: nil, deviceName: nil, isEnduvaOriginated: true),
                workout(.other("tennis"), hoursAgo: 300),
            ])

        // Read access off: Enduva's own workout is visible, the tennis session is hidden. That proves nothing.
        await fixture.store.setOtherAppsHidden(true)
        #expect(await fixture.importer.catchUp().status == .completed)
        #expect(try fixture.stateStore.load().workoutTypesVersion == 0)
        #expect(try fixture.stateStore.load().backfillAnchorData == nil)

        await fixture.store.setOtherAppsHidden(false)
        #expect(await fixture.importer.catchUp().importedCount == 1)
        #expect(try fixture.stateStore.load().workoutTypesVersion == HealthKitImportState.currentWorkoutTypesVersion)
    }

    @Test func resumesAnInterruptedBackfillWithoutDuplicates() async throws {
        let fixture = try makeFixture(pageSize: 2)
        let padel = (1...4).map { workout(.other("padel"), hoursAgo: Double(300 - $0)) }
        try await upgradeFromLegacy(fixture, skipped: padel)

        // Backfill pages: [run, padel 1], [padel 2, padel 3], [padel 4]. Consent goes away while padel 3 is read,
        // after padel 2 was created but before the second page was checkpointed.
        let fetches = Counter()
        await fixture.store.setOnSamplesFetch { [consent = fixture.consent] in
            if fetches.next() == 3 { consent.set(false) }
        }
        #expect(await fixture.importer.catchUp().status == .consentRequired)
        var state = try fixture.stateStore.load()
        #expect(state.workoutTypesVersion == 0)
        #expect(state.importedWorkouts[padel[0].id] != nil && state.importedWorkouts[padel[1].id] == nil)
        let created = try await fixture.engine.items(ActivityEntity.self)
        let padel2 = try #require(created.first { $0.payload.externalId == padel[1].id.uuidString.lowercased() })

        await fixture.store.setOnSamplesFetch(nil)
        fixture.consent.set(true)
        let fetchesBefore = await fixture.store.followUpSampleQueryCount
        let resumed = await fixture.importer.catchUp()
        #expect(resumed.status == .completed && resumed.importedCount == 2)
        // The checkpointed first page is not read again: only padel 2 (replayed), 3 and 4.
        #expect(await fixture.store.followUpSampleQueryCount - fetchesBefore == 3)
        state = try fixture.stateStore.load()
        #expect(state.workoutTypesVersion == HealthKitImportState.currentWorkoutTypesVersion)
        #expect(state.importedWorkouts[padel[1].id]?.activityId == padel2.id)
        let activities = try await fixture.engine.items(ActivityEntity.self)
        #expect(activities.count == 5)
        #expect(Set(activities.compactMap(\.payload.externalId)).count == 5)
    }

    /// Issue #707: an earlier version read condensed series samples as a few averages minutes apart.
    @Test func rereadsTheSamplesOfImportedWorkoutsOnce() async throws {
        let fixture = try makeFixture()
        let run = workout(.running, hoursAgo: 5000)
        func heartRate(_ bpm: Double, every seconds: Double) -> HealthKitWorkoutSamples {
            HealthKitWorkoutSamples(
                heartRateBpm: stride(from: 0, to: 5400, by: seconds).map {
                    let date = run.startedAt.addingTimeInterval($0)
                    return HealthKitQuantityPoint(startDate: date, endDate: date, value: bpm)
                })
        }
        await fixture.store.addWorkout(run, samples: heartRate(150, every: 600))
        #expect(await fixture.importer.catchUp().streamsUploaded == 1)
        await fixture.store.updateSamples(for: run.id, samples: heartRate(160, every: 5))
        #expect(await fixture.importer.catchUp().streamsUploaded == 0)

        var legacy = try fixture.stateStore.load()
        legacy.samplesVersion = 0
        try fixture.stateStore.save(legacy)
        #expect(await fixture.importer.catchUp().streamsUploaded == 1)
        let state = try fixture.stateStore.load()
        #expect(state.samplesVersion == HealthKitImportState.currentSamplesVersion)
        #expect(state.pendingRouteWorkoutIds.isEmpty)
        // The new values replace the old averages at shared timestamps (0, 600 …) and fill the time between.
        let activityId = try #require(state.importedWorkouts[run.id]?.activityId)
        let uploaded = try #require(try await fixture.streams.decodedPayloads(for: activityId).last)
        #expect(uploaded.time == Array(stride(from: 0, to: 5400, by: 5)))
        #expect(uploaded.heartRate?.allSatisfy { $0 == 160 } == true)
        #expect(await fixture.importer.catchUp().streamsUploaded == 0)
    }

    @Test func aNewImportNeedsNoBackfill() {
        #expect(HealthKitImportState().workoutTypesVersion == HealthKitImportState.currentWorkoutTypesVersion)
        let legacy = try? JSONDecoder().decode(HealthKitImportState.self, from: Data("{}".utf8))
        #expect(legacy?.workoutTypesVersion == 0)
        #expect(HealthKitImportState().samplesVersion == HealthKitImportState.currentSamplesVersion)
        #expect(legacy?.samplesVersion == 0)
    }
}
