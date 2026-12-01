import CoreLocation
import EnduvaKit
import Foundation
import HealthKit
import Testing

@testable import Enduva

/// Simulator-runnable integration tests verifying HealthKit app configuration, localization, consent gating, and
/// synthetic HealthKit workout import + late-arriving GPS route updates.
struct HealthKitImportFlowTests {
    @Test func infoPlistDeclaresHealthShareUsageDescription() {
        let description = Bundle.main.object(forInfoDictionaryKey: "NSHealthShareUsageDescription") as? String
        #expect(description?.isEmpty == false)
    }

    @Test(arguments: [
        "healthImport.connect", "healthImport.consentRequired", "healthImport.route.delayed",
        "healthImport.route.none", "healthImport.syncNow", "onboarding.healthKit.title",
        "onboarding.healthKit.connect", "settings.connected", "sport.run", "sport.swimPool",
    ])
    func healthImportStringsAreTranslatedInEnglishAndGerman(key: String) throws {
        for language in ["en", "de"] {
            let path = try #require(Bundle.main.path(forResource: language, ofType: "lproj"))
            let value = try #require(Bundle(path: path)).localizedString(forKey: key, value: nil, table: nil)
            #expect(value != key && !value.isEmpty)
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
            locations: locations,
            heartRateBpm: samples.heartRateBpm,
            distanceMeters: samples.distanceMeters,
            speedMps: samples.speedMps,
            cadencePerMin: samples.cadencePerMin,
            powerWatts: samples.powerWatts,
            strokeCount: samples.strokeCount
        )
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

    func workout(by id: UUID) async throws -> HealthKitWorkoutRecord? {
        id == record.id ? record : nil
    }

    func samples(for workout: HealthKitWorkoutRecord) async throws -> HealthKitWorkoutSamples {
        samples
    }
}

private actor InMemoryActivityServer: SyncTransport, ActivityStreamTransport {
    private var records: [UUID: SyncRecord] = [:]
    private var streamUploads: [UUID: Int] = [:]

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
    }

    func streamUploadCount(for activityId: UUID) -> Int {
        streamUploads[activityId, default: 0]
    }
}
