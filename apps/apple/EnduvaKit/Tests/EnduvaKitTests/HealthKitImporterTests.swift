import Foundation
import Testing

@testable import EnduvaKit

private final class ConsentFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var granted: Bool
    init(_ granted: Bool) { self.granted = granted }
    var value: Bool { lock.withLock { granted } }
    func set(_ newValue: Bool) { lock.withLock { granted = newValue } }
}

private func makeRun(
    id: UUID = UUID(),
    start: Date,
    durationS: Double = 1800,
    distanceM: Double = 5000
) -> HealthKitWorkoutRecord {
    HealthKitWorkoutRecord(
        id: id,
        sportKind: .running,
        isIndoor: false,
        startedAt: start,
        endedAt: start.addingTimeInterval(durationS),
        activeDurationS: durationS,
        timeZoneIdentifier: "Europe/Berlin",
        totalDistanceM: distanceM,
        totalEnergyKcal: 360,
        deviceName: "Apple Watch"
    )
}

private struct ImporterFixture {
    let importer: HealthKitImporter
    let store: MockHealthKitStore
    let server: FakeSyncServer
    let engine: SyncEngine
    let streams: MockActivityStreamTransport
    let consentFlag: ConsentFlag
}

@Suite struct HealthKitImporterTests {
    private let baseNow = Date(timeIntervalSince1970: 1_800_050_000)

    private func makeFixture(
        zoneSource: APIThresholdsSource? = nil,
        consent: Bool = true,
        authState: HealthKitAuthorizationState = .requested,
        pageSize: Int = 50,
        stateStore: any HealthKitImportStateStore = InMemoryHealthKitImportStateStore()
    ) throws -> ImporterFixture {
        let server = FakeSyncServer()
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(),
            account: account,
            transport: server,
            now: { self.baseNow }
        )
        let store = MockHealthKitStore(authState: authState)
        let streams = MockActivityStreamTransport()
        let flag = ConsentFlag(consent)
        let importer = HealthKitImporter(
            healthStore: store,
            syncEngine: engine,
            streamTransport: streams,
            stateStore: stateStore,
            hasHealthDataConsent: { flag.value },
            zoneSource: zoneSource,
            options: HealthKitImportOptions(pageSize: pageSize),
            now: { self.baseNow }
        )
        return ImporterFixture(
            importer: importer, store: store, server: server, engine: engine, streams: streams, consentFlag: flag)
    }

    @Test func enforcesGDPRHealthDataConsentBeforeAuthorizationAndImport() async throws {
        let fixture = try makeFixture(consent: false, authState: .notRequested)
        await fixture.store.addWorkout(makeRun(start: baseNow.addingTimeInterval(-3600)))

        await #expect(throws: HealthKitImportError.consentRequired) {
            try await fixture.importer.requestAuthorization()
        }
        #expect(await fixture.store.requestAuthorizationCount == 0)

        let blocked = await fixture.importer.catchUp()
        #expect(blocked.status == .consentRequired)
        #expect(await fixture.store.anchoredWorkoutsCallCount == 0)
        #expect(try await fixture.engine.items(ActivityEntity.self).isEmpty)

        // Granting GDPR consent enables authorization and import.
        fixture.consentFlag.set(true)
        let auth = try await fixture.importer.requestAuthorization()
        #expect(auth == .requested)
        let imported = await fixture.importer.catchUp()
        #expect(imported.status == .completed && imported.importedCount == 1)
    }

    @Test func paginatesAnchoredQueriesAndPersistsAnchorAcrossRestarts() async throws {
        let tempURL = FileManager.default.temporaryDirectory
            .appending(path: "hk-state-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: tempURL) }
        let diskStore = FileHealthKitImportStateStore(fileURL: tempURL)

        let fixture = try makeFixture(pageSize: 2, stateStore: diskStore)
        for index in 0..<5 {
            let start = baseNow.addingTimeInterval(-Double((index + 1) * 7200))
            await fixture.store.addWorkout(
                makeRun(start: start),
                samples: HealthKitWorkoutSamples(
                    heartRateBpm: [HealthKitQuantityPoint(startDate: start.addingTimeInterval(10), value: 150)])
            )
        }

        let first = await fixture.importer.catchUp()
        #expect(first.status == .completed)
        #expect(first.importedCount == 5)
        #expect(first.streamsUploaded == 5)
        #expect(await fixture.store.anchoredWorkoutsCallCount == 3)
        #expect(try await fixture.engine.items(ActivityEntity.self).count == 5)

        // Reload state from disk and verify anchor persisted (only 1 empty anchored query page on second pass).
        let persisted = try diskStore.load()
        #expect(persisted.workoutAnchorData != nil && persisted.importedWorkouts.count == 5)

        let second = await fixture.importer.catchUp()
        #expect(second.status == .completed && second.importedCount == 0 && second.updatedCount == 0)
        #expect(try await fixture.engine.items(ActivityEntity.self).count == 5)
    }

    @Test func lateArrivingRouteUpdatesExistingActivityAndUploadsNewStreamRevision() async throws {
        let fixture = try makeFixture()
        let workoutId = UUID()
        let start = baseNow.addingTimeInterval(-3600)
        let initialHR = [
            HealthKitQuantityPoint(startDate: start.addingTimeInterval(60), value: 155),
            HealthKitQuantityPoint(startDate: start.addingTimeInterval(600), value: 162),
        ]
        await fixture.store.addWorkout(
            makeRun(id: workoutId, start: start, durationS: 1800, distanceM: 8400),
            samples: HealthKitWorkoutSamples(heartRateBpm: initialHR))

        let first = await fixture.importer.catchUp()
        #expect(first.status == .completed && first.importedCount == 1 && first.pendingRouteCount == 1)
        let itemsAfterFirst = try await fixture.engine.items(ActivityEntity.self)
        let activityId = try #require(itemsAfterFirst.first?.id)
        #expect(itemsAfterFirst.count == 1 && itemsAfterFirst[0].payload.elevationGainM == nil)

        var edited = itemsAfterFirst[0].payload
        edited.title = "Evening Lake Run"
        edited.rpe = 7
        try await fixture.engine.update(ActivityEntity.self, id: activityId, edited)
        #expect(await fixture.engine.sync() == .synced)

        await attachLateRoute(to: fixture.store, workoutId: workoutId, start: start, initialHR: initialHR)

        let second = await fixture.importer.catchUp()
        #expect(second.status == .completed && second.importedCount == 0 && second.updatedCount == 1)
        #expect(second.streamsUploaded == 1 && second.pendingRouteCount == 0)

        let itemsAfterSecond = try await fixture.engine.items(ActivityEntity.self)
        #expect(itemsAfterSecond.count == 1 && itemsAfterSecond[0].id == activityId)
        #expect(itemsAfterSecond[0].payload.title == "Evening Lake Run" && itemsAfterSecond[0].payload.rpe == 7)
        #expect(
            itemsAfterSecond[0].payload.maxHeartRate == 174 && (itemsAfterSecond[0].payload.elevationGainM ?? 0) > 0)

        let revisions = try await fixture.streams.decodedPayloads(for: activityId)
        #expect(revisions.count == 2 && revisions[0].lat == nil && revisions[1].lat?.compactMap(\.self).count == 3)
    }

    @Test func stalledQueryStopsAndIgnoresLateCallbacks() async throws {
        let stopped = ConsentFlag(false)
        do {
            _ = try await HealthQueryReply<Int>.wait(timeout: .milliseconds(5)) { reply in
                return {
                    stopped.set(true)
                    reply.resume(returning: 1)
                }
            }
            Issue.record("Expected timeout")
        } catch let error as URLError {
            #expect(error.code == .timedOut)
        }
        #expect(stopped.value)
    }

    @Test(arguments: [false, true])
    func sensorOnlyRetryKeepsKnownRoutePending(remoteSensors: Bool) async throws {
        let fixture = try makeFixture()
        let run = makeRun(start: baseNow.addingTimeInterval(-3600))
        await fixture.store.addWorkout(run, samples: HealthKitWorkoutSamples())
        await attachLateRoute(to: fixture.store, workoutId: run.id, start: run.startedAt, initialHR: [])
        _ = await fixture.importer.catchUp()
        let uploads = await fixture.streams.uploads
        let activityId = try #require(uploads.first?.activityId)
        let samples = HealthKitWorkoutSamples(heartRateBpm: [
            HealthKitQuantityPoint(startDate: run.startedAt, value: 140)
        ])
        await fixture.store.updateSamples(for: run.id, samples: samples)
        let sensors = HealthKitStreamBuilder.build(startedAt: run.startedAt, endedAt: run.endedAt, samples: samples)
        #expect(sensors != nil)
        await fixture.streams.setRemoteStream(remoteSensors ? sensors : nil, for: activityId)
        let retry = await fixture.importer.reimport(workoutId: run.id)
        #expect(retry.status == .offline && retry.streamsUploaded == 0)
        let entries = try await fixture.importer.importedWorkouts()
        #expect(entries.first?.streamUploaded == false)
        #expect(await fixture.streams.uploads.count == 1)
    }

    @Test func manualCheckRepairsMissingRemoteRouteOnce() async throws {
        let fixture = try makeFixture()
        let run = makeRun(start: baseNow.addingTimeInterval(-3600))
        await fixture.store.addWorkout(run, samples: HealthKitWorkoutSamples())
        await attachLateRoute(to: fixture.store, workoutId: run.id, start: run.startedAt, initialHR: [])
        let first = await fixture.importer.catchUp()
        #expect(first.streamsUploaded == 1)
        let uploads = await fixture.streams.uploads
        let activityId = try #require(uploads.first?.activityId)
        await fixture.streams.setRemoteStream(nil, for: activityId)
        let repaired = await fixture.importer.reimport(workoutId: run.id)
        #expect(repaired.streamsUploaded == 1)
        let again = await fixture.importer.reimport(workoutId: run.id)
        #expect(again.streamsUploaded == 0)
        let revisions = try await fixture.streams.decodedPayloads(for: activityId)
        #expect(revisions.last?.lat?.compactMap(\.self).count == 3)
    }

    private func attachLateRoute(
        to store: MockHealthKitStore,
        workoutId: UUID,
        start: Date,
        initialHR: [HealthKitQuantityPoint]
    ) async {
        let lateLocations = [
            HealthKitLocationPoint(timestamp: start, latitude: 52.5200, longitude: 13.4050, altitude: 30, speed: 3.5),
            HealthKitLocationPoint(
                timestamp: start.addingTimeInterval(600), latitude: 52.5280, longitude: 13.4100, altitude: 65,
                speed: 3.7),
            HealthKitLocationPoint(
                timestamp: start.addingTimeInterval(1200), latitude: 52.5360, longitude: 13.4150, altitude: 90,
                speed: 3.8),
        ]
        let updatedHR = initialHR + [HealthKitQuantityPoint(startDate: start.addingTimeInterval(1200), value: 174)]
        await store.updateSamples(
            for: workoutId,
            samples: HealthKitWorkoutSamples(locations: lateLocations, heartRateBpm: updatedHR),
            routeRef: HealthKitRouteRef(id: UUID(), startDate: start, endDate: start.addingTimeInterval(1800))
        )
    }

    @Test func deduplicatesAgainstServerActivitiesAndRespectsDeletedTombstones() async throws {
        let fixture = try makeFixture()
        let workoutId = UUID()
        let start = baseNow.addingTimeInterval(-7200)
        let run = makeRun(id: workoutId, start: start)
        let existingPayload = try #require(HealthKitWorkoutMapper.map(record: run, samples: .empty)?.activity)

        // Simulate activity already synced from another device before this device ever ran HealthKit import.
        let otherDevice = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: fixture.server, now: { baseNow })
        let serverId = try await otherDevice.create(ActivityEntity.self, existingPayload)
        #expect(await otherDevice.sync() == .synced)

        await fixture.store.addWorkout(run)
        let report = await fixture.importer.catchUp()
        #expect(report.status == .completed && report.importedCount == 0)
        let items = try await fixture.engine.items(ActivityEntity.self)
        #expect(items.count == 1 && items[0].id == serverId)

        // User deletes the activity; subsequent re-import must not resurrect it (delete wins).
        try await fixture.engine.delete(ActivityEntity.self, id: serverId)
        #expect(await fixture.engine.sync() == .synced)
        let afterDelete = await fixture.importer.reimport(workoutId: workoutId)
        #expect(afterDelete.status == .completed && afterDelete.importedCount == 0)
        #expect(try await fixture.engine.items(ActivityEntity.self).isEmpty)
    }

    @Test func queuesOfflineAndUploadsPendingStreamOnForegroundCatchUp() async throws {
        let fixture = try makeFixture()
        let start = baseNow.addingTimeInterval(-1800)
        await fixture.store.addWorkout(
            makeRun(start: start),
            samples: HealthKitWorkoutSamples(
                heartRateBpm: [HealthKitQuantityPoint(startDate: start.addingTimeInterval(30), value: 145)])
        )
        await fixture.server.setOffline(true)

        let offlineReport = await fixture.importer.catchUp()
        #expect(offlineReport.status == .offline && offlineReport.importedCount == 1)
        #expect(offlineReport.streamsUploaded == 0)
        #expect(try await fixture.engine.pendingCount() == 1)

        // Reconnect and run foreground catch-up: sync pushes activity and uploads pending stream.
        await fixture.server.setOffline(false)
        let onlineReport = await fixture.importer.catchUp()
        #expect(onlineReport.status == .completed && onlineReport.importedCount == 0)
        #expect(onlineReport.streamsUploaded == 1)
        #expect(try await fixture.engine.pendingCount() == 0)
    }
}

extension HealthKitImporterTests {
    private func thresholdsResponse(manual: Bool) -> String {
        let zones = manual ? "[110,130,150,170]" : "null"
        let values = """
            "hrMax":190,"hrRest":null,"lthr":null,"thresholdSpeedMps":null,"cssMps":null,"hrZoneBoundaries":\(zones)
            """
        let history = manual ? "[{\"validFrom\":\"2026-12-01\",\(values)}]" : "[]"
        return """
            {"date":"2026-12-18","values":{\(values)},"estimated":[],"overrides":\(history)}
            """
    }

    @Test(arguments: [false, true])
    func importsOnlyAutomaticZones(manual: Bool) async throws {
        let api = APIStub.server()
        api.answer = (200, thresholdsResponse(manual: manual))
        let fixture = try makeFixture(zoneSource: APIThresholdsSource(client: api.config.api.client { "access" }))
        let zones: [Double] = [115, 135, 155, 175]
        await fixture.store.setZones(zones)
        let report = await fixture.importer.catchUp()
        #expect(report.status == .completed)
        let request = try #require(api.request)
        if manual {
            #expect(request.method == "GET")
            #expect(request.path == "/v1/me/thresholds")
        } else {
            #expect(request.method == "PUT")
            #expect(request.path == "/v1/me/thresholds/2026-12-18")
            #expect(request.body["appleHealth"] as? Bool == true)
            #expect(request.body["hrZoneBoundaries"] as? [Double] == zones)
        }
    }

    @Test func withdrawalDuringRestingAuthorizationPreventsReadingSamples() async throws {
        let api = APIStub.server()
        let fixture = try makeFixture(zoneSource: APIThresholdsSource(client: api.config.api.client { "access" }))
        let flag = fixture.consentFlag
        await fixture.store.setRestingAuthorization { flag.set(false) }
        let report = await fixture.importer.catchUp()
        #expect(report.status == .consentRequired)
        #expect(await fixture.store.restingReads == 0)
        #expect(api.request == nil)
    }

    @Test func retriesFailedRestingSyncAndSkipsIncompleteDays() async throws {
        let api = APIStub.server()
        let state = InMemoryHealthKitImportStateStore()
        let source = APIThresholdsSource(client: api.config.api.client { "access" })
        let fixture = try makeFixture(zoneSource: source, stateStore: state)
        await fixture.store.setResting(["2026-01-01": 57, "2099-01-01": 75])
        api.answer = (503, "{}")
        let first = await fixture.importer.catchUp()
        #expect(first.status == .completed)
        #expect(try state.load().restingSync == nil)
        api.answer = (200, thresholdsResponse(manual: false))
        _ = await fixture.importer.catchUp()
        let batch = try #require(api.request?.body["restingDays"] as? [[String: Any]])
        #expect(batch.count == 1)
        #expect(batch.first?["bpm"] as? Double == 57)
        #expect(try state.load().restingSync != nil)
    }

    @Test func preferenceChangeDuringWorkoutImportRechecksZones() async throws {
        let api = APIStub.server()
        api.answer = (200, thresholdsResponse(manual: false))
        let fixture = try makeFixture(zoneSource: APIThresholdsSource(client: api.config.api.client { "access" }))
        let old: [Double] = [110, 130, 150, 170]
        let latest: [Double] = [115, 135, 155, 175]
        let store = fixture.store
        let importer = fixture.importer
        await store.setZones(old)
        await store.addWorkout(makeRun(start: baseNow.addingTimeInterval(-3600)))
        await store.setOnSamplesFetch { [weak importer, weak store] in
            await store?.setOnSamplesFetch(nil)
            #expect(api.request?.body["hrZoneBoundaries"] as? [Double] == old)
            await store?.setZones(latest)
            await importer?.preferencesDidChange()
        }
        let report = await importer.catchUp()
        #expect(report.status == .completed)
        #expect(api.request?.body["hrZoneBoundaries"] as? [Double] == latest)
    }

}
