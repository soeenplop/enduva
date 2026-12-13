import CoreLocation
import EnduvaKit
import Foundation
import HealthKit
import Testing

@testable import Enduva

/// Simulator-runnable integration tests verifying HealthKit app configuration, English/German InfoPlist + string
/// catalog localizations, production `LiveHealthKitStore` queries on Simulator HealthKit, and synthetic workout +
/// late-arriving GPS route updates.
struct HealthKitImportFlowTests {
    @Test func infoPlistUsageDescriptionIsLocalizedInEnglishAndGerman() throws {
        let baseDescription = Bundle.main.object(forInfoDictionaryKey: "NSHealthShareUsageDescription") as? String
        #expect(baseDescription?.isEmpty == false)
        for (language, expectedSubstring) in [("en", "Apple Health"), ("de", "Apple Health")] {
            let path = try #require(Bundle.main.path(forResource: language, ofType: "lproj"))
            let value = try #require(Bundle(path: path))
                .localizedString(forKey: "NSHealthShareUsageDescription", value: nil, table: "InfoPlist")
            #expect(value != "NSHealthShareUsageDescription" && value.contains(expectedSubstring))
        }
        let dePath = try #require(Bundle.main.path(forResource: "de", ofType: "lproj"))
        let deValue = try #require(Bundle(path: dePath))
            .localizedString(forKey: "NSHealthShareUsageDescription", value: nil, table: "InfoPlist")
        #expect(deValue.contains("Trainings"))
    }

    @Test(arguments: [
        "healthImport.longImport", "healthImport.route.pending",
        "healthImport.connect", "healthImport.consentRequired", "healthImport.permissionsHint",
        "healthImport.route.delayed", "healthImport.route.none", "healthImport.status.requested",
        "healthImport.syncNow", "healthImport.confirm.allow", "consent.setup.allowAll",
        "sport.run", "sport.swimPool",
    ])
    func healthImportStringsAreTranslatedInEnglishAndGerman(key: String) throws {
        for language in ["en", "de"] {
            let path = try #require(Bundle.main.path(forResource: language, ofType: "lproj"))
            let value = try #require(Bundle(path: path)).localizedString(forKey: key, value: nil, table: nil)
            #expect(value != key && !value.isEmpty)
        }
    }

    /// Exercises production `LiveHealthKitStore` directly against the iOS Simulator's `HKHealthStore`:
    /// real `HKQueryAnchor` archive/unarchive round-trips, source-scoped fallback predicates (`HKSource.default()`),
    /// and live anchored workout/route/sample queries. Under `CODE_SIGNING_ALLOWED=NO` (unsigned CI simulator builds),
    /// iOS Simulator withholds `com.apple.developer.healthkit` (`HKError.errorAuthorizationDenied`), which is verified
    /// cleanly without hanging; under signed Simulator/Xcode runs, real `HKAnchoredObjectQuery` queries run and (when
    /// authorized) seed a live `HKWorkout` + late `HKWorkoutRoute` via `HKWorkoutBuilder` and `HKWorkoutRouteBuilder`.
    @Test func liveHealthKitStoreQueriesSimulatorHealthKitAndRoundTripsAnchors() async throws {
        let hkStore = HKHealthStore()
        let liveStore = LiveHealthKitStore(store: hkStore)
        #expect(liveStore.isAvailable)
        let authState = await liveStore.authorizationState()
        #expect(authState == .notRequested || authState == .requested)

        // Real HKQueryAnchor secure-coding archive/unarchive round-trip.
        let anchor = HKQueryAnchor(fromValue: 42)
        let archived = try #require(LiveHealthKitStore.archiveAnchor(anchor))
        #expect(LiveHealthKitStore.unarchiveAnchor(archived) == anchor)
        let start = Date(timeIntervalSince1970: 1_800_100_000)

        do {
            let workoutsPage1 = try await liveStore.anchoredWorkouts(anchor: nil, limit: 50)
            #expect(workoutsPage1.newAnchorData != nil)
            let workoutsPage2 = try await liveStore.anchoredWorkouts(anchor: workoutsPage1.newAnchorData, limit: 50)
            #expect(workoutsPage2.newAnchorData != nil)

            let routesPage1 = try await liveStore.anchoredRoutes(anchor: nil, limit: 50)
            #expect(routesPage1.newAnchorData != nil)
            let routesPage2 = try await liveStore.anchoredRoutes(anchor: routesPage1.newAnchorData, limit: 50)
            #expect(routesPage2.newAnchorData != nil)

            let sourceScoped = HealthKitSDKConverter.scopedFallbackPredicate(
                startDate: start, endDate: start.addingTimeInterval(600), source: .default())
            #expect(sourceScoped is NSCompoundPredicate)
            #expect(
                HealthKitSDKConverter.scopedFallbackPredicate(
                    startDate: start, endDate: start.addingTimeInterval(600), source: nil) == nil)

            #expect(try await liveStore.workout(by: UUID()) == nil)
            let probe = makeSyntheticRunRecord(start: start, end: start.addingTimeInterval(600))
            let samples = try await liveStore.samples(for: probe)
            #expect(samples.locations.isEmpty)

            if hkStore.authorizationStatus(for: HKObjectType.workoutType()) == .sharingAuthorized,
                hkStore.authorizationStatus(for: HKSeriesType.workoutRoute()) == .sharingAuthorized
            {
                try await verifyLiveSeededWorkoutAndLateRoute(hkStore: hkStore, liveStore: liveStore)
            }
        } catch let error as HKError
            where error.code == .errorAuthorizationDenied || error.code == .errorAuthorizationNotDetermined
        {
            // Expected in headless CI when unsigned (`CODE_SIGNING_ALLOWED=NO`) or before the OS HealthKit permission
            // sheet has been accepted on the simulator.
            #expect(!error.localizedDescription.isEmpty)
        }
    }

    @Test func syntheticHealthKitWorkoutImportsAndLateRouteUpdatesActivity() async throws {
        let start = Date(timeIntervalSince1970: 1_800_100_000)
        let end = start.addingTimeInterval(1800)
        let store = SimulatorHealthKitStore(
            record: makeSyntheticRunRecord(start: start, end: end), samples: makeInitialSamples(start: start))
        let server = InMemoryActivityServer()
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: UUID(), transport: server,
            now: { end.addingTimeInterval(60) })
        let importer = HealthKitImporter(
            healthStore: store, syncEngine: engine, streamTransport: server,
            stateStore: InMemoryHealthKitImportStateStore(), hasHealthDataConsent: { true },
            now: { end.addingTimeInterval(60) })

        let first = await importer.catchUp()
        #expect(first.status == .completed && first.importedCount == 1 && first.pendingRouteCount == 1)
        let activities1 = try await engine.items(ActivityEntity.self)
        #expect(activities1.count == 1 && activities1[0].payload.sport == .run)
        let activityId = activities1[0].id

        await store.attachRoute(
            locations: makeSyntheticRoute(start: start),
            routeRef: HealthKitRouteRef(id: UUID(), startDate: start, endDate: end))

        let second = await importer.catchUp()
        #expect(second.status == .completed && second.importedCount == 0 && second.updatedCount == 1)
        #expect(second.pendingRouteCount == 0)

        let activities2 = try await engine.items(ActivityEntity.self)
        #expect(activities2.count == 1 && activities2[0].id == activityId)
        #expect(await server.streamUploadCount(for: activityId) == 2)
        #expect(await server.lastStream(for: activityId)?.lat?.compactMap(\.self).count == 3)
    }

    private func verifyLiveSeededWorkoutAndLateRoute(hkStore: HKHealthStore, liveStore: LiveHealthKitStore) async throws
    {
        let start = Date().addingTimeInterval(-2400)
        let end = start.addingTimeInterval(1800)
        let config = HKWorkoutConfiguration()
        config.activityType = .running
        config.locationType = .outdoor
        let builder = HKWorkoutBuilder(healthStore: hkStore, configuration: config, device: nil)
        try await builder.beginCollection(at: start)
        try await builder.endCollection(at: end)
        let savedWorkout = try #require(try await builder.finishWorkout())

        let server = InMemoryActivityServer()
        let engine = try SyncEngine(container: SyncEngine.inMemoryContainer(), account: UUID(), transport: server)
        let importer = HealthKitImporter(
            healthStore: liveStore, syncEngine: engine, streamTransport: server,
            stateStore: InMemoryHealthKitImportStateStore(), hasHealthDataConsent: { true })

        let first = await importer.catchUp()
        #expect(first.status == .completed && first.importedCount >= 1)
        let matched = try #require(
            try await engine.items(ActivityEntity.self).first {
                $0.payload.externalId == savedWorkout.uuid.uuidString.lowercased()
            })

        let routeBuilder = HKWorkoutRouteBuilder(healthStore: hkStore, device: nil)
        let clLocations = [
            CLLocation(
                coordinate: CLLocationCoordinate2D(latitude: 52.52, longitude: 13.405),
                altitude: 34, horizontalAccuracy: 5, verticalAccuracy: 4, course: 0, speed: 3.5, timestamp: start),
            CLLocation(
                coordinate: CLLocationCoordinate2D(latitude: 52.53, longitude: 13.415),
                altitude: 72, horizontalAccuracy: 5, verticalAccuracy: 4, course: 0, speed: 3.6,
                timestamp: start.addingTimeInterval(600)),
        ]
        try await routeBuilder.insertRouteData(clLocations)
        _ = try await routeBuilder.finishRoute(with: savedWorkout, metadata: nil)

        let uploadsBeforeRoute = await server.streamUploadCount(for: matched.id)
        let second = await importer.catchUp()
        #expect(second.status == .completed)
        let sameItems = try await engine.items(ActivityEntity.self).filter {
            $0.payload.externalId == savedWorkout.uuid.uuidString.lowercased()
        }
        #expect(sameItems.count == 1 && sameItems[0].id == matched.id)
        // The seeded activity itself receives a new stream revision carrying the late route's GPS points.
        #expect(await server.streamUploadCount(for: matched.id) == uploadsBeforeRoute + 1)
        let stream = try #require(await server.lastStream(for: matched.id))
        let latitudes = try #require(stream.lat).compactMap(\.self)
        #expect(latitudes.count == clLocations.count)
        #expect(abs((latitudes.first ?? 0) - clLocations[0].coordinate.latitude) < 0.000_01)
    }

    private func makeSyntheticRunRecord(start: Date, end: Date) -> HealthKitWorkoutRecord {
        let lapEvent = HKWorkoutEvent(
            type: .segment, dateInterval: DateInterval(start: start, duration: 300), metadata: nil)
        return HealthKitWorkoutRecord(
            id: UUID(), sportKind: .running, isIndoor: false, startedAt: start, endedAt: end,
            activeDurationS: 1800, timeZoneIdentifier: "Europe/Berlin", totalDistanceM: 8400, totalEnergyKcal: 450,
            deviceName: "Apple Watch",
            events: [
                HealthKitWorkoutEvent(
                    kind: .segment, startDate: lapEvent.dateInterval.start, endDate: lapEvent.dateInterval.end,
                    distanceM: 1000)
            ])
    }

    private func makeInitialSamples(start: Date) -> HealthKitWorkoutSamples {
        let bpmUnit = HKUnit.count().unitDivided(by: .minute())
        let hrSample = HKQuantitySample(
            type: HKQuantityType(.heartRate), quantity: HKQuantity(unit: bpmUnit, doubleValue: 162),
            start: start.addingTimeInterval(60), end: start.addingTimeInterval(60))
        return HealthKitWorkoutSamples(
            heartRateBpm: [HealthKitSDKConverter.quantityPoint(from: hrSample, unit: bpmUnit)])
    }

    private func makeSyntheticRoute(start: Date) -> [HealthKitLocationPoint] {
        [
            CLLocation(
                coordinate: CLLocationCoordinate2D(latitude: 52.5200, longitude: 13.4050),
                altitude: 34, horizontalAccuracy: 5, verticalAccuracy: 4, course: 0, speed: 3.5, timestamp: start),
            CLLocation(
                coordinate: CLLocationCoordinate2D(latitude: 52.5250, longitude: 13.4100),
                altitude: 62, horizontalAccuracy: 5, verticalAccuracy: 4, course: 0, speed: 3.6,
                timestamp: start.addingTimeInterval(600)),
            CLLocation(
                coordinate: CLLocationCoordinate2D(latitude: 52.5300, longitude: 13.4150),
                altitude: 88, horizontalAccuracy: 5, verticalAccuracy: 4, course: 0, speed: 3.7,
                timestamp: start.addingTimeInterval(1200)),
        ].map(HealthKitSDKConverter.locationPoint(from:))
    }
}

private actor SimulatorHealthKitStore: HealthKitStoreProtocol {
    nonisolated let isAvailable = true
    private var record: HealthKitWorkoutRecord
    private var samples: HealthKitWorkoutSamples
    private var routes: [HealthKitRouteRef] = []
    private var deliveredWorkout = false
    private var deliveredRoutes = 0

    init(record: HealthKitWorkoutRecord, samples: HealthKitWorkoutSamples) {
        self.record = record
        self.samples = samples
    }

    func attachRoute(locations: [HealthKitLocationPoint], routeRef: HealthKitRouteRef) {
        samples = HealthKitWorkoutSamples(
            locations: locations, heartRateBpm: samples.heartRateBpm, distanceMeters: samples.distanceMeters,
            speedMps: samples.speedMps, cadencePerMin: samples.cadencePerMin, powerWatts: samples.powerWatts,
            strokeCount: samples.strokeCount)
        routes.append(routeRef)
    }

    func authorizationState() async -> HealthKitAuthorizationState { .requested }
    func requestAuthorization() async throws {}

    func anchoredWorkouts(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredWorkoutsPage {
        guard !deliveredWorkout else {
            return HealthKitAnchoredWorkoutsPage(workouts: [], newAnchorData: Data("1".utf8), rawCount: 0)
        }
        deliveredWorkout = true
        return HealthKitAnchoredWorkoutsPage(workouts: [record], newAnchorData: Data("1".utf8), rawCount: 1)
    }

    func anchoredRoutes(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredRoutesPage {
        let pending = Array(routes.dropFirst(deliveredRoutes))
        deliveredRoutes = routes.count
        return HealthKitAnchoredRoutesPage(
            routes: pending, newAnchorData: Data("\(deliveredRoutes)".utf8), rawCount: pending.count)
    }

    func workout(by id: UUID) async throws -> HealthKitWorkoutRecord? { id == record.id ? record : nil }
    func samples(
        for workout: HealthKitWorkoutRecord,
        checkpoint: @escaping HealthKitReadCheckpoint
    ) async throws -> HealthKitWorkoutSamples { samples }
}

private actor InMemoryActivityServer: SyncTransport, ActivityStreamTransport {
    private var records: [UUID: SyncRecord] = [:]
    private var streamUploads: [UUID: Int] = [:]
    private var lastStreams: [UUID: ActivityStreamPayload] = [:]

    func push(_ mutations: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult] {
        mutations.map { mutation in
            let nextVersion = (records[mutation.entityId]?.version ?? 0) + 1
            let record = SyncRecord(
                entity: mutation.entity, id: mutation.entityId, version: nextVersion,
                deleted: mutation.op == .delete, data: mutation.payload)
            records[mutation.entityId] = record
            return SyncResult(mutationId: mutation.mutationId, status: .applied, version: nextVersion, record: record)
        }
    }

    func pull(cursor: String?, limit: Int) async throws(SyncTransportError) -> SyncChanges {
        SyncChanges(changes: [], cursor: cursor ?? "0", hasMore: false)
    }

    func snapshot(page: String?) async throws(SyncTransportError) -> SyncSnapshotPage {
        SyncSnapshotPage(records: Array(records.values), nextPage: nil, cursor: "0")
    }

    func upload(activityId: UUID, gzipData: Data) async throws(ActivityStreamUploadError) {
        streamUploads[activityId, default: 0] += 1
        lastStreams[activityId] = (try? Gzip.decompress(gzipData)).flatMap {
            try? JSONDecoder().decode(ActivityStreamPayload.self, from: $0)
        }
    }

    func existingStream(activityId: UUID) async throws(ActivityStreamUploadError) -> ActivityStreamPayload? {
        lastStreams[activityId]
    }

    func streamUploadCount(for activityId: UUID) -> Int { streamUploads[activityId, default: 0] }

    func lastStream(for activityId: UUID) -> ActivityStreamPayload? { lastStreams[activityId] }
}
