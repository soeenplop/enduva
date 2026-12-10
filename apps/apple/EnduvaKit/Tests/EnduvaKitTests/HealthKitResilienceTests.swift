import Foundation
import HealthKit
import Testing

@testable import EnduvaKit

/// Wraps `FakeSyncServer` and rejects the first matching create with a configured reason (e.g. `constraint_violation`
/// or `consent_required`) so tests can verify rejected-create reconciliation.
private actor RejectingSyncTransport: SyncTransport {
    private let server: FakeSyncServer
    private var rejectReason: String?

    init(server: FakeSyncServer, rejectReason: String?) {
        self.server = server
        self.rejectReason = rejectReason
    }

    func setRejectReason(_ reason: String?) { rejectReason = reason }

    func push(_ mutations: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult] {
        if let reason = rejectReason {
            return mutations.map { mutation in
                SyncResult(
                    mutationId: mutation.mutationId, status: .rejected(reason: reason), version: nil, record: nil)
            }
        }
        return try await server.push(mutations)
    }

    func pull(cursor: String?, limit: Int) async throws(SyncTransportError) -> SyncChanges {
        try await server.pull(cursor: cursor, limit: limit)
    }

    func snapshot(page: String?) async throws(SyncTransportError) -> SyncSnapshotPage {
        try await server.snapshot(page: page)
    }
}

/// Tests covering Findings 3, 4, 5, 6, and 7: rejected-create reconciliation, remote stream protection, durable route
/// checkpointing, source/device fallback filtering, and byte-bounded sync push batching.
@Suite struct HealthKitResilienceTests {
    private let baseNow = Date(timeIntervalSince1970: 1_800_120_000)

    @Test func rejectedDuplicateCreateAdoptsServerActivityAndAppliesLateRoute() async throws {
        let server = FakeSyncServer()
        let workoutId = UUID()
        let start = baseNow.addingTimeInterval(-3600)
        let run = makeRun(id: workoutId, start: start)
        let payload = try #require(HealthKitWorkoutMapper.map(record: run, samples: .empty)?.activity)

        // Device A already pushed the activity for this HealthKit UUID.
        let deviceA = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { baseNow })
        let canonicalId = try await deviceA.create(ActivityEntity.self, payload)
        #expect(await deviceA.sync() == .synced)

        // Device B's first push hits unique constraint_violation before it pulled device A's row.
        let rejecting = RejectingSyncTransport(server: server, rejectReason: "constraint_violation")
        let deviceB = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: rejecting, now: { baseNow })
        let storeB = MockHealthKitStore(authState: .requested)
        let streamsB = MockActivityStreamTransport()
        let hrPoints = [HealthKitQuantityPoint(startDate: start.addingTimeInterval(30), value: 155)]
        await storeB.addWorkout(run, samples: HealthKitWorkoutSamples(heartRateBpm: hrPoints))
        let losingId = try await deviceB.create(ActivityEntity.self, payload)
        let stateStore = makeUnconfirmedStateStore(workoutId: workoutId, activityId: losingId, start: start)

        #expect(await deviceB.sync() == .synced)
        await rejecting.setRejectReason(nil)

        let route = [
            HealthKitLocationPoint(timestamp: start, latitude: 52.52, longitude: 13.405, altitude: 30, speed: 3.4),
            HealthKitLocationPoint(
                timestamp: start.addingTimeInterval(600), latitude: 52.53, longitude: 13.415, altitude: 70, speed: 3.5),
        ]
        await storeB.updateSamples(
            for: workoutId, samples: HealthKitWorkoutSamples(locations: route, heartRateBpm: hrPoints),
            routeRef: HealthKitRouteRef(id: UUID(), startDate: start, endDate: start.addingTimeInterval(1800)))

        let importer = HealthKitImporter(
            healthStore: storeB, syncEngine: deviceB, streamTransport: streamsB, stateStore: stateStore,
            hasHealthDataConsent: { true }, now: { baseNow })
        let report = await importer.catchUp()
        #expect(report.status == .completed && report.streamsUploaded == 1)
        let finalItems = try await deviceB.items(ActivityEntity.self)
        #expect(finalItems.count == 1 && finalItems[0].id == canonicalId)
        let uploaded = try await streamsB.decodedPayloads(for: canonicalId)
        #expect(uploaded.count == 1 && uploaded[0].lat?.compactMap(\.self).count == 2)
    }

    private func makeUnconfirmedStateStore(
        workoutId: UUID,
        activityId: UUID,
        start: Date
    ) -> InMemoryHealthKitImportStateStore {
        InMemoryHealthKitImportStateStore(
            HealthKitImportState(
                workoutAnchorData: Data("1".utf8),
                importedWorkouts: [
                    workoutId: ImportedWorkoutState(
                        workoutId: workoutId, activityId: activityId, sport: .run, startedAt: start,
                        endedAt: start.addingTimeInterval(1800), distanceM: 5000, isIndoor: false, expectedRoute: true,
                        hasRoute: false, hasHeartRate: true, routePointCount: 0, heartRateSampleCount: 1,
                        streamFingerprint: nil, streamUploaded: false, confirmedOnServer: false,
                        importedAt: baseNow, lastCheckedAt: baseNow)
                ]))
    }

    @Test func consentRejectedCreateRetriesCleanlyOnceConsentIsGranted() async throws {
        let server = FakeSyncServer()
        let rejecting = RejectingSyncTransport(server: server, rejectReason: "consent_required")
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: rejecting, now: { baseNow })
        let store = MockHealthKitStore(authState: .requested)
        let streams = MockActivityStreamTransport()
        let stateStore = InMemoryHealthKitImportStateStore()
        let workoutId = UUID()
        await store.addWorkout(makeRun(id: workoutId, start: baseNow.addingTimeInterval(-3600)))

        let importer = HealthKitImporter(
            healthStore: store, syncEngine: engine, streamTransport: streams, stateStore: stateStore,
            hasHealthDataConsent: { true }, now: { baseNow })
        _ = await importer.catchUp()
        // Create was rejected by server; workout is queued for retry instead of stranded as a tombstone.
        #expect(try stateStore.load().pendingRetryWorkoutIds.contains(workoutId))
        #expect(try await engine.items(ActivityEntity.self).isEmpty)

        // Server accepts writes once consent is active; next catch-up imports it cleanly.
        await rejecting.setRejectReason(nil)
        let retry = await importer.catchUp()
        #expect(retry.status == .completed && retry.importedCount == 1)
        #expect(try stateStore.load().pendingRetryWorkoutIds.isEmpty)
        #expect(try await engine.items(ActivityEntity.self).count == 1)
    }
}

extension HealthKitResilienceTests {
    @Test func adoptingExistingActivityDoesNotOverwriteRicherServerRouteStream() async throws {
        let server = FakeSyncServer()
        let workoutId = UUID()
        let start = baseNow.addingTimeInterval(-3600)
        let run = makeRun(id: workoutId, start: start)
        let payload = try #require(HealthKitWorkoutMapper.map(record: run, samples: .empty)?.activity)

        let deviceA = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { baseNow })
        let activityId = try await deviceA.create(ActivityEntity.self, payload)
        #expect(await deviceA.sync() == .synced)

        // Server already has a full GPS + HR stream uploaded by device A.
        let streamsB = MockActivityStreamTransport()
        await streamsB.setRemoteStream(
            ActivityStreamPayload(
                time: [0, 10, 30], lat: [52.52, 52.53, 52.54], lng: [13.405, 13.41, 13.42],
                heartRate: [150, 152, nil]),
            for: activityId)

        let deviceB = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { baseNow })
        let storeB = MockHealthKitStore(authState: .requested)
        await storeB.addWorkout(
            run,
            samples: HealthKitWorkoutSamples(
                heartRateBpm: [HealthKitQuantityPoint(startDate: start.addingTimeInterval(10), value: 152)]))

        let importer = HealthKitImporter(
            healthStore: storeB, syncEngine: deviceB, streamTransport: streamsB,
            stateStore: InMemoryHealthKitImportStateStore(), hasHealthDataConsent: { true }, now: { baseNow })
        let report = await importer.catchUp()
        #expect(report.status == .completed && report.streamsUploaded == 0 && report.pendingRouteCount == 0)
        #expect(await streamsB.uploads.isEmpty)

        // A later HR-only pass adds a timestamp while retaining the existing GPS stream.
        await storeB.updateSamples(
            for: workoutId,
            samples: HealthKitWorkoutSamples(heartRateBpm: [
                HealthKitQuantityPoint(startDate: start.addingTimeInterval(10), value: 152),
                HealthKitQuantityPoint(startDate: start.addingTimeInterval(20), value: 158),
            ]))
        let second = await importer.reimport(workoutId: workoutId)
        #expect(second.status == .completed && second.streamsUploaded == 1)
        let uploaded = try #require(try await streamsB.decodedPayloads(for: activityId).first)
        #expect(uploaded.time == [0, 10, 20, 30])
        #expect(uploaded.lat == [52.52, 52.53, nil, 52.54])
        #expect(uploaded.heartRate == [150, 152, 158, nil])
    }

    @Test func adoptingEqualSummaryStreamsPreservesRemoteGPSAndAddsLocalHeartRate() async throws {
        let server = FakeSyncServer()
        let start = baseNow.addingTimeInterval(-3600)
        let workoutId = UUID()
        let run = makeRun(id: workoutId, start: start)
        let payload = try #require(HealthKitWorkoutMapper.map(record: run, samples: .empty)?.activity)

        let deviceA = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { baseNow })
        let activityId = try await deviceA.create(ActivityEntity.self, payload)
        #expect(await deviceA.sync() == .synced)

        let locations = [0.0, 10].map {
            HealthKitLocationPoint(
                timestamp: start.addingTimeInterval($0), latitude: 52.52, longitude: 13.405, altitude: 30, speed: 3)
        }
        let heartRate = [
            HealthKitQuantityPoint(startDate: start, value: 150),
            HealthKitQuantityPoint(startDate: start.addingTimeInterval(5), value: 160),
        ]
        let streams = MockActivityStreamTransport()
        await streams.setRemoteStream(
            ActivityStreamPayload(
                time: [0, 5, 10], lat: [52.52, 52.53, 52.52], lng: [13.405, 13.41, 13.405],
                altitude: [30, 42, 30], heartRate: [150, nil, nil], speed: [3, 4, 3]),
            for: activityId)
        let deviceB = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { baseNow })
        let store = MockHealthKitStore(authState: .requested)
        await store.addWorkout(run, samples: HealthKitWorkoutSamples(locations: locations, heartRateBpm: heartRate))
        let importer = HealthKitImporter(
            healthStore: store, syncEngine: deviceB, streamTransport: streams,
            stateStore: InMemoryHealthKitImportStateStore(), hasHealthDataConsent: { true }, now: { baseNow })
        let report = await importer.catchUp()
        #expect(report.status == .completed && report.streamsUploaded == 1)
        let uploaded = try #require(try await streams.decodedPayloads(for: activityId).first)
        #expect(uploaded.time == [0, 5, 10])
        #expect(uploaded.lat == [52.52, 52.53, 52.52])
        #expect(uploaded.lng == [13.405, 13.41, 13.405])
        #expect(uploaded.altitude == [30, 42, 30])
        #expect(uploaded.heartRate == [150, 160, nil])
        #expect(uploaded.speed == [3, 4, 3])
    }

    @Test func failedRouteRefreshRecoversOldWorkoutFromDurablePendingQueue() async throws {
        let server = FakeSyncServer()
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { baseNow })
        let store = MockHealthKitStore(authState: .requested)
        let streams = MockActivityStreamTransport()
        let stateStore = InMemoryHealthKitImportStateStore()

        // 30-day-old workout (far beyond the 7-day lookback window).
        let oldStart = baseNow.addingTimeInterval(-30 * 24 * 60 * 60)
        let workoutId = UUID()
        await store.addWorkout(makeRun(id: workoutId, start: oldStart))
        let importer = HealthKitImporter(
            healthStore: store, syncEngine: engine, streamTransport: streams, stateStore: stateStore,
            hasHealthDataConsent: { true }, now: { baseNow })
        let first = await importer.catchUp()
        #expect(first.status == .completed && first.importedCount == 1)

        // Late route arrives, but workout lookup fails during pass 2 AFTER route anchor advances.
        let lateRoute = [
            HealthKitLocationPoint(timestamp: oldStart, latitude: 52.52, longitude: 13.405, altitude: 30),
            HealthKitLocationPoint(
                timestamp: oldStart.addingTimeInterval(600), latitude: 52.53, longitude: 13.415, altitude: 65),
        ]
        await store.updateSamples(
            for: workoutId, samples: HealthKitWorkoutSamples(locations: lateRoute),
            routeRef: HealthKitRouteRef(id: UUID(), startDate: oldStart, endDate: oldStart.addingTimeInterval(1800)))
        await store.setFailNextWorkoutLookup(true)

        let failed = await importer.catchUp()
        #expect(failed.status == .failed)
        #expect(try stateStore.load().pendingRouteWorkoutIds.contains(workoutId))

        // Pass 3 has NO new routes from HealthKit, yet recovers from pendingRouteWorkoutIds and uploads the route!
        let recovered = await importer.catchUp()
        #expect(recovered.status == .completed && recovered.streamsUploaded == 1)
        #expect(try stateStore.load().pendingRouteWorkoutIds.isEmpty)
        let activityId = try #require(try await engine.items(ActivityEntity.self).first?.id)
        let payloads = try await streams.decodedPayloads(for: activityId)
        #expect(payloads.last?.lat?.compactMap(\.self).count == 2)
    }

    @Test func fallbackFilterExcludesOtherDeviceSamplesAndPushBatchesByByteSize() async throws {
        let watch = HKDevice(
            name: "Apple Watch", manufacturer: "Apple Inc.", model: "Watch", hardwareVersion: nil,
            firmwareVersion: nil, softwareVersion: nil, localIdentifier: "watch-1", udiDeviceIdentifier: nil)
        let phone = HKDevice(
            name: "iPhone", manufacturer: "Apple Inc.", model: "iPhone", hardwareVersion: nil,
            firmwareVersion: nil, softwareVersion: nil, localIdentifier: "phone-1", udiDeviceIdentifier: nil)
        let distanceType = HKQuantityType(.distanceWalkingRunning)
        let watchSample = HKQuantitySample(
            type: distanceType, quantity: HKQuantity(unit: .meter(), doubleValue: 100),
            start: baseNow, end: baseNow.addingTimeInterval(30), device: watch, metadata: nil)
        let phoneSample = HKQuantitySample(
            type: distanceType, quantity: HKQuantity(unit: .meter(), doubleValue: 95),
            start: baseNow, end: baseNow.addingTimeInterval(30), device: phone, metadata: nil)

        let unknownDeviceSample = HKQuantitySample(
            type: distanceType, quantity: HKQuantity(unit: .meter(), doubleValue: 90),
            start: baseNow, end: baseNow.addingTimeInterval(30), device: nil, metadata: nil)

        // A known workout device requires the same device on every unassociated sample, missing metadata included.
        let filtered = HealthKitSDKConverter.filterFallbackSamples(
            [watchSample, phoneSample, unknownDeviceSample], expectedDevice: watch)
        #expect(filtered.map(\.uuid) == [watchSample.uuid])
        // Without the raw workout's source (workout gone) there is no time-range fallback at all.
        #expect(
            HealthKitSDKConverter.scopedFallbackPredicate(
                startDate: baseNow, endDate: baseNow.addingTimeInterval(600), source: nil) == nil)

        // Byte-bounded push batching: 8 pool swims with 1,000 laps each (~1.1 MiB total) split across multiple pushes.
        let server = FakeSyncServer()
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { baseNow })
        let laps = (0..<1000).map { index in
            ActivityLap(
                index: index, kind: .pool_length, startOffsetS: Double(index * 30), durationS: 30, distanceM: 25,
                avgHeartRate: 145, avgSpeedMps: 0.83)
        }
        for index in 0..<8 {
            let swim = ActivityData(
                sport: .swim_pool, startedAt: baseNow.addingTimeInterval(Double(index * 3600)),
                timeZone: "Europe/Berlin", durationS: 30_000, distanceM: 25_000, source: .healthkit,
                externalId: UUID().uuidString.lowercased(), laps: laps)
            try await engine.create(ActivityEntity.self, swim)
        }

        #expect(await engine.sync() == .synced)
        #expect(try await engine.pendingCount() == 0)
        #expect(await server.pushes.count >= 2)
        #expect(try await engine.items(ActivityEntity.self).count == 8)
    }

    private func makeRun(id: UUID, start: Date) -> HealthKitWorkoutRecord {
        HealthKitWorkoutRecord(
            id: id, sportKind: .running, isIndoor: false, startedAt: start, endedAt: start.addingTimeInterval(1800),
            activeDurationS: 1800, timeZoneIdentifier: "Europe/Berlin", totalDistanceM: 5000, deviceName: "Apple Watch")
    }
}
