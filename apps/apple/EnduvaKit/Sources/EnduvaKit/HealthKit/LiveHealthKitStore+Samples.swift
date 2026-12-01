import CoreLocation
import Foundation
import HealthKit

/// Thread-safe accumulator for batched `HKWorkoutRouteQuery` callbacks under Swift 6 strict concurrency.
private final class RouteBatchCollector: @unchecked Sendable {
    private let lock = NSLock()
    private var points: [HealthKitLocationPoint] = []
    private var completed = false

    func append(_ batch: [HealthKitLocationPoint]) {
        lock.withLock { points.append(contentsOf: batch) }
    }

    func finish() -> [HealthKitLocationPoint]? {
        lock.withLock {
            guard !completed else { return nil }
            completed = true
            return points
        }
    }

    func claimFailure() -> Bool {
        lock.withLock {
            guard !completed else { return false }
            completed = true
            return true
        }
    }
}

/// Where quantity samples for one workout come from: the samples HealthKit associates with the workout, else a
/// time-range fallback scoped to the workout's source and device.
private struct QuantityQueryScope {
    let workout: HKWorkout
    let fallbackPredicate: NSPredicate?
    let expectedDevice: HKDevice?

    init(record: HealthKitWorkoutRecord, hkWorkout: HKWorkout) {
        self.workout = hkWorkout
        self.fallbackPredicate = HealthKitSDKConverter.scopedFallbackPredicate(
            startDate: record.startedAt,
            endDate: record.endedAt,
            source: hkWorkout.sourceRevision.source
        )
        self.expectedDevice = hkWorkout.device
    }
}

extension LiveHealthKitStore {
    public func samples(
        for workout: HealthKitWorkoutRecord,
        checkpoint: @escaping HealthKitReadCheckpoint
    ) async throws -> HealthKitWorkoutSamples {
        // Stops between the individual queries once the task is cancelled or `checkpoint` refuses (consent, session).
        let next: @Sendable () async throws -> Void = {
            try Task.checkCancellation()
            try await checkpoint()
        }
        try await next()
        // A workout deleted since the anchored page has no samples to attribute; never fall back to time alone.
        guard let hkWorkout = try await rawWorkout(by: workout.id) else { return .empty }
        try await next()
        let locations = try await routeLocations(for: hkWorkout)
        let scope = QuantityQueryScope(record: workout, hkWorkout: hkWorkout)

        let bpmUnit = HKUnit.count().unitDivided(by: .minute())
        let mpsUnit = HKUnit.meter().unitDivided(by: .second())
        try await next()
        let heartRate = try await quantitySamples(.heartRate, scope: scope, unit: bpmUnit)
        try await next()
        let distance = try await distanceSamples(for: workout.sportKind, scope: scope)
        try await next()
        let speed = try await speedSamples(for: workout.sportKind, scope: scope, unit: mpsUnit)
        try await next()
        let cadence = try await cadenceSamples(for: workout.sportKind, scope: scope, unit: bpmUnit)
        try await next()
        let power = try await powerSamples(for: workout.sportKind, scope: scope)
        try await next()
        let strokes = try await quantitySamples(.swimmingStrokeCount, scope: scope, unit: .count())
        try await next()

        return HealthKitWorkoutSamples(
            locations: locations,
            heartRateBpm: heartRate,
            distanceMeters: distance,
            speedMps: speed,
            cadencePerMin: cadence,
            powerWatts: power,
            strokeCount: strokes
        )
    }

    func rawWorkout(by id: UUID) async throws -> HKWorkout? {
        let predicate = HKQuery.predicateForObject(with: id)
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKSampleQuery(
                sampleType: HKObjectType.workoutType(),
                predicate: predicate,
                limit: 1,
                sortDescriptors: nil
            ) { _, samples, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                continuation.resume(returning: samples?.first as? HKWorkout)
            }
            store.execute(query)
        }
    }

    private func routeLocations(for workout: HKWorkout) async throws -> [HealthKitLocationPoint] {
        let predicate = HKQuery.predicateForObjects(from: workout)
        let routes: [HKWorkoutRoute] = try await withCheckedThrowingContinuation { continuation in
            let query = HKSampleQuery(
                sampleType: HKSeriesType.workoutRoute(),
                predicate: predicate,
                limit: HKObjectQueryNoLimit,
                sortDescriptors: [NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: true)]
            ) { _, samples, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                continuation.resume(returning: samples as? [HKWorkoutRoute] ?? [])
            }
            store.execute(query)
        }
        var allLocations: [HealthKitLocationPoint] = []
        for route in routes {
            allLocations += try await locations(in: route)
        }
        return allLocations.sorted { $0.timestamp < $1.timestamp }
    }

    private func locations(in route: HKWorkoutRoute) async throws -> [HealthKitLocationPoint] {
        try await withCheckedThrowingContinuation { continuation in
            let collector = RouteBatchCollector()
            let query = HKWorkoutRouteQuery(route: route) { _, batch, done, error in
                if let error {
                    if collector.claimFailure() { continuation.resume(throwing: error) }
                    return
                }
                if let batch {
                    collector.append(batch.map(HealthKitSDKConverter.locationPoint(from:)))
                }
                if done, let result = collector.finish() {
                    continuation.resume(returning: result)
                }
            }
            store.execute(query)
        }
    }

    private func distanceSamples(
        for sport: HealthKitSportKind,
        scope: QuantityQueryScope
    ) async throws -> [HealthKitQuantityPoint] {
        let identifier: HKQuantityTypeIdentifier =
            switch sport {
            case .cycling: .distanceCycling
            case .swimming: .distanceSwimming
            default: .distanceWalkingRunning
            }
        return try await quantitySamples(identifier, scope: scope, unit: .meter())
    }

    private func speedSamples(
        for sport: HealthKitSportKind,
        scope: QuantityQueryScope,
        unit: HKUnit
    ) async throws -> [HealthKitQuantityPoint] {
        switch sport {
        case .running:
            return try await quantitySamples(.runningSpeed, scope: scope, unit: unit)
        case .cycling:
            return try await quantitySamples(.cyclingSpeed, scope: scope, unit: unit)
        default:
            return []
        }
    }

    private func cadenceSamples(
        for sport: HealthKitSportKind,
        scope: QuantityQueryScope,
        unit: HKUnit
    ) async throws -> [HealthKitQuantityPoint] {
        switch sport {
        case .cycling:
            return try await quantitySamples(.cyclingCadence, scope: scope, unit: unit)
        case .running, .hiking, .walking:
            return try await stepCadenceSamples(scope: scope)
        default:
            return []
        }
    }

    private func powerSamples(
        for sport: HealthKitSportKind,
        scope: QuantityQueryScope
    ) async throws -> [HealthKitQuantityPoint] {
        switch sport {
        case .cycling:
            return try await quantitySamples(.cyclingPower, scope: scope, unit: .watt())
        case .running:
            return try await quantitySamples(.runningPower, scope: scope, unit: .watt())
        default:
            return []
        }
    }

    private func quantitySamples(
        _ identifier: HKQuantityTypeIdentifier,
        scope: QuantityQueryScope,
        unit: HKUnit
    ) async throws -> [HealthKitQuantityPoint] {
        let raw = try await scopedQuantitySamples(identifier, scope: scope)
        return raw.map { HealthKitSDKConverter.quantityPoint(from: $0, unit: unit) }
    }

    private func stepCadenceSamples(scope: QuantityQueryScope) async throws -> [HealthKitQuantityPoint] {
        let raw = try await scopedQuantitySamples(.stepCount, scope: scope)
        return raw.compactMap(HealthKitSDKConverter.cadencePoint(fromStepSample:))
    }

    /// Queries workout-associated samples first (`HKQuery.predicateForObjects(from: workout)`), falling back to a
    /// source- and device-scoped time-range query only when no samples were explicitly linked to the workout.
    private func scopedQuantitySamples(
        _ identifier: HKQuantityTypeIdentifier,
        scope: QuantityQueryScope
    ) async throws -> [HKQuantitySample] {
        let associated = try await rawQuantitySamples(
            identifier, predicate: HKQuery.predicateForObjects(from: scope.workout))
        guard associated.isEmpty, let fallbackPredicate = scope.fallbackPredicate else { return associated }
        let fallback = try await rawQuantitySamples(identifier, predicate: fallbackPredicate)
        return HealthKitSDKConverter.filterFallbackSamples(fallback, expectedDevice: scope.expectedDevice)
    }

    private func rawQuantitySamples(
        _ identifier: HKQuantityTypeIdentifier,
        predicate: NSPredicate
    ) async throws -> [HKQuantitySample] {
        let sort = [NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: true)]
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKSampleQuery(
                sampleType: HKQuantityType(identifier),
                predicate: predicate,
                limit: HKObjectQueryNoLimit,
                sortDescriptors: sort
            ) { _, samples, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                continuation.resume(returning: samples as? [HKQuantitySample] ?? [])
            }
            store.execute(query)
        }
    }
}
