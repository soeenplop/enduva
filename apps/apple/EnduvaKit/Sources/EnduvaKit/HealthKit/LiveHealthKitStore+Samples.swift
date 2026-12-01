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
        return try await withCheckedThrowingContinuation { continuation in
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
        var fallback: (() async throws -> [HKQuantitySample])?
        if let predicate = scope.fallbackPredicate {
            fallback = {
                let samples = try await self.rawQuantitySamples(identifier, predicate: predicate)
                return HealthKitSDKConverter.filterFallbackSamples(samples, expectedDevice: scope.expectedDevice)
            }
        }
        return try await HealthKitQuerySequence.associatedOrFallback(
            gate: scope.gate,
            associated: {
                try await rawQuantitySamples(identifier, predicate: HKQuery.predicateForObjects(from: scope.workout))
            },
            fallback: fallback)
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
