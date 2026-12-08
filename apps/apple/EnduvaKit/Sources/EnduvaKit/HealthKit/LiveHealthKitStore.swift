import Foundation
import HealthKit

/// Production `HealthKitStoreProtocol` backed by `HKHealthStore`.
public final class LiveHealthKitStore: HealthKitStoreProtocol, @unchecked Sendable {
    public static var isAvailable: Bool { HKHealthStore.isHealthDataAvailable() }

    let store: HKHealthStore

    public init(store: HKHealthStore = HKHealthStore()) {
        self.store = store
    }

    public var isAvailable: Bool { Self.isAvailable }

    public static var readTypes: Set<HKObjectType> {
        var types: Set<HKObjectType> = [HKObjectType.workoutType(), HKSeriesType.workoutRoute()]
        let quantityIds: [HKQuantityTypeIdentifier] = [
            .heartRate,
            .activeEnergyBurned,
            .distanceWalkingRunning,
            .distanceCycling,
            .distanceSwimming,
            .swimmingStrokeCount,
            .runningSpeed,
            .cyclingSpeed,
            .cyclingCadence,
            .cyclingPower,
            .runningPower,
            .stepCount,
            .vo2Max,
            .bodyMass,
        ]
        for identifier in quantityIds {
            types.insert(HKQuantityType(identifier))
        }
        return types
    }

    /// What the diary writes to Health (task 3.7b): nutrition, water and weight.
    public static var shareTypes: Set<HKSampleType> {
        Set(HealthNutritionKind.allCases.map { LiveHealthNutritionStore.type($0) })
    }

    public func authorizationState() async -> HealthKitAuthorizationState {
        guard isAvailable else { return .unavailable }
        do {
            let status = try await store.statusForAuthorizationRequest(toShare: Self.shareTypes, read: Self.readTypes)
            return status == .unnecessary ? .requested : .notRequested
        } catch {
            return .notRequested
        }
    }

    public func requestAuthorization() async throws {
        guard isAvailable else { return }
        try await store.requestAuthorization(toShare: Self.shareTypes, read: Self.readTypes)
    }

    public func anchoredWorkouts(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredWorkoutsPage {
        let queryAnchor = Self.unarchiveAnchor(anchor)
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKAnchoredObjectQuery(
                type: HKObjectType.workoutType(),
                predicate: nil,
                anchor: queryAnchor,
                limit: limit
            ) { _, samples, deletedObjects, newAnchor, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                let workouts = (samples as? [HKWorkout] ?? []).map(HealthKitSDKConverter.workoutRecord(from:))
                let deleted = (deletedObjects ?? []).map(\.uuid)
                let rawCount = (samples?.count ?? 0) + deleted.count
                continuation.resume(
                    returning: HealthKitAnchoredWorkoutsPage(
                        workouts: workouts,
                        deletedIds: deleted,
                        newAnchorData: Self.archiveAnchor(newAnchor),
                        rawCount: rawCount
                    ))
            }
            store.execute(query)
        }
    }

    public func anchoredRoutes(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredRoutesPage {
        let queryAnchor = Self.unarchiveAnchor(anchor)
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKAnchoredObjectQuery(
                type: HKSeriesType.workoutRoute(),
                predicate: nil,
                anchor: queryAnchor,
                limit: limit
            ) { _, samples, deletedObjects, newAnchor, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                let routes = (samples as? [HKWorkoutRoute] ?? []).map {
                    HealthKitRouteRef(id: $0.uuid, startDate: $0.startDate, endDate: $0.endDate)
                }
                let rawCount = (samples?.count ?? 0) + (deletedObjects?.count ?? 0)
                continuation.resume(
                    returning: HealthKitAnchoredRoutesPage(
                        routes: routes,
                        newAnchorData: Self.archiveAnchor(newAnchor),
                        rawCount: rawCount
                    ))
            }
            store.execute(query)
        }
    }

    public func workout(by id: UUID) async throws -> HealthKitWorkoutRecord? {
        guard let hkWorkout = try await rawWorkout(by: id) else { return nil }
        return HealthKitSDKConverter.workoutRecord(from: hkWorkout)
    }

    public static func archiveAnchor(_ anchor: HKQueryAnchor?) -> Data? {
        guard let anchor else { return nil }
        return try? NSKeyedArchiver.archivedData(withRootObject: anchor, requiringSecureCoding: true)
    }

    public static func unarchiveAnchor(_ data: Data?) -> HKQueryAnchor? {
        guard let data else { return nil }
        return try? NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: data)
    }
}
