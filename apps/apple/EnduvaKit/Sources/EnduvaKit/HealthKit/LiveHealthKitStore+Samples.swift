import CoreLocation
import Foundation
import HealthKit

/// Thread-safe accumulator for batched query callbacks (routes, quantity series) under Swift 6 strict concurrency.
private final class BatchCollector<Point: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var points: [Point] = []
    private var completed = false

    func append(_ batch: [Point]) {
        lock.withLock { points.append(contentsOf: batch) }
    }

    func finish() -> [Point]? {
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
/// time-range fallback scoped to the workout's source and device. `gate` runs before each of those queries.
private struct QuantityQueryScope {
    let workout: HKWorkout
    let fallbackPredicate: NSPredicate?
    let expectedDevice: HKDevice?
    let gate: HealthKitReadCheckpoint

    init(record: HealthKitWorkoutRecord, hkWorkout: HKWorkout, gate: @escaping HealthKitReadCheckpoint) {
        self.workout = hkWorkout
        self.gate = gate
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
        // Runs before every single query, nested ones included: stops once the task is cancelled or `checkpoint`
        // refuses (consent, session).
        let gate: HealthKitReadCheckpoint = {
            try Task.checkCancellation()
            try await checkpoint()
        }
        try await gate()
        // A workout deleted since the anchored page has no samples to attribute; never fall back to time alone.
        guard let hkWorkout = try await rawWorkout(by: workout.id) else { return .empty }
        let locations = try await routeLocations(for: hkWorkout, gate: gate)
        let scope = QuantityQueryScope(record: workout, hkWorkout: hkWorkout, gate: gate)

        let bpmUnit = HKUnit.count().unitDivided(by: .minute())
        let mpsUnit = HKUnit.meter().unitDivided(by: .second())
        let heartRate = try await quantitySamples(.heartRate, scope: scope, unit: bpmUnit)
        let distance = try await distanceSamples(for: workout.sportKind, scope: scope)
        let speed = try await speedSamples(for: workout.sportKind, scope: scope, unit: mpsUnit)
        let cadence = try await cadenceSamples(for: workout.sportKind, scope: scope, unit: bpmUnit)
        let power = try await powerSamples(for: workout.sportKind, scope: scope)
        let strokes = try await quantitySamples(.swimmingStrokeCount, scope: scope, unit: .count())
        try await gate()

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
        return try await boundedQuery { continuation in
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
            return query
        }
    }

    private func routeLocations(
        for workout: HKWorkout,
        gate: HealthKitReadCheckpoint
    ) async throws -> [HealthKitLocationPoint] {
        try await gate()
        let list = try await routes(of: workout)
        let points = try await HealthKitQuerySequence.each(list, gate: gate) { try await locations(in: $0) }
        return points.sorted { $0.timestamp < $1.timestamp }
    }

    private func routes(of workout: HKWorkout) async throws -> [HKWorkoutRoute] {
        let predicate = HKQuery.predicateForObjects(from: workout)
        return try await boundedQuery { continuation in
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
            return query
        }
    }

    private func locations(in route: HKWorkoutRoute) async throws -> [HealthKitLocationPoint] {
        try await boundedQuery { continuation in
            let collector = BatchCollector<HealthKitLocationPoint>()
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
            return query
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
        // Workout-associated samples first, falling back to a source- and device-scoped time-range query only when no
        // samples were explicitly linked to the workout.
        var fallback: (() async throws -> [HealthKitQuantityPoint])?
        if let predicate = scope.fallbackPredicate {
            fallback = {
                let samples = try await self.rawQuantitySamples(identifier, predicate: predicate)
                return try await self.points(
                    of: HealthKitSDKConverter.filterFallbackSamples(samples, expectedDevice: scope.expectedDevice),
                    identifier, predicate: predicate, unit: unit, gate: scope.gate)
            }
        }
        return try await HealthKitQuerySequence.associatedOrFallback(
            gate: scope.gate,
            associated: {
                let predicate = HKQuery.predicateForObjects(from: scope.workout)
                let samples = try await rawQuantitySamples(identifier, predicate: predicate)
                return try await points(of: samples, identifier, predicate: predicate, unit: unit, gate: scope.gate)
            },
            fallback: fallback)
    }

    private func stepCadenceSamples(scope: QuantityQueryScope) async throws -> [HealthKitQuantityPoint] {
        let steps = try await quantitySamples(.stepCount, scope: scope, unit: .count())
        return steps.compactMap(HealthKitSDKConverter.cadencePoint(fromSteps:))
    }

    /// The individual quantities of `samples`, which `predicate` matched. HealthKit condenses older workouts into series
    /// samples (`count > 1`) whose own quantity is only their average or sum, minutes apart (#707).
    private func points(
        of samples: [HKQuantitySample],
        _ identifier: HKQuantityTypeIdentifier,
        predicate: NSPredicate,
        unit: HKUnit,
        gate: HealthKitReadCheckpoint
    ) async throws -> [HealthKitQuantityPoint] {
        guard samples.contains(where: { $0.count > 1 }) else {
            return samples.map { HealthKitSDKConverter.quantityPoint(from: $0, unit: unit) }
        }
        try await gate()
        let ids = Set(samples.map(\.uuid))
        return try await boundedQuery { continuation in
            let collector = BatchCollector<HealthKitQuantityPoint>()
            let query = HKQuantitySeriesSampleQuery(
                quantityType: HKQuantityType(identifier), predicate: predicate
            ) { _, quantity, interval, sample, done, error in
                if let error {
                    if collector.claimFailure() { continuation.resume(throwing: error) }
                    return
                }
                if let quantity, let interval, let sample, ids.contains(sample.uuid) {
                    collector.append([
                        HealthKitQuantityPoint(
                            startDate: interval.start, endDate: interval.end, value: quantity.doubleValue(for: unit))
                    ])
                }
                if done, let result = collector.finish() { continuation.resume(returning: result) }
            }
            query.includeSample = true
            query.orderByQuantitySampleStartDate = true
            return query
        }
    }

    private func rawQuantitySamples(
        _ identifier: HKQuantityTypeIdentifier,
        predicate: NSPredicate
    ) async throws -> [HKQuantitySample] {
        let sort = [NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: true)]
        return try await boundedQuery { continuation in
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
            return query
        }
    }
}
