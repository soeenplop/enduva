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

extension LiveHealthKitStore {
    public func samples(for workout: HealthKitWorkoutRecord) async throws -> HealthKitWorkoutSamples {
        let hkWorkout = try await rawWorkout(by: workout.id)
        let locations: [HealthKitLocationPoint] =
            if let hkWorkout { try await routeLocations(for: hkWorkout) } else { [] }
        let predicate = HKQuery.predicateForSamples(
            withStart: workout.startedAt, end: workout.endedAt, options: .strictStartDate)

        let bpmUnit = HKUnit.count().unitDivided(by: .minute())
        let mpsUnit = HKUnit.meter().unitDivided(by: .second())
        let heartRate = try await quantitySamples(.heartRate, predicate: predicate, unit: bpmUnit)
        let distance = try await distanceSamples(for: workout.sportKind, predicate: predicate)
        let speed = try await speedSamples(for: workout.sportKind, predicate: predicate, unit: mpsUnit)
        let cadence = try await cadenceSamples(for: workout.sportKind, predicate: predicate, unit: bpmUnit)
        let power = try await powerSamples(for: workout.sportKind, predicate: predicate)
        let strokes = try await quantitySamples(.swimmingStrokeCount, predicate: predicate, unit: .count())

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
        predicate: NSPredicate
    ) async throws -> [HealthKitQuantityPoint] {
        let identifier: HKQuantityTypeIdentifier =
            switch sport {
            case .cycling: .distanceCycling
            case .swimming: .distanceSwimming
            default: .distanceWalkingRunning
            }
        return try await quantitySamples(identifier, predicate: predicate, unit: .meter())
    }

    private func speedSamples(
        for sport: HealthKitSportKind,
        predicate: NSPredicate,
        unit: HKUnit
    ) async throws -> [HealthKitQuantityPoint] {
        switch sport {
        case .running:
            return try await quantitySamples(.runningSpeed, predicate: predicate, unit: unit)
        case .cycling:
            return try await quantitySamples(.cyclingSpeed, predicate: predicate, unit: unit)
        default:
            return []
        }
    }

    private func cadenceSamples(
        for sport: HealthKitSportKind,
        predicate: NSPredicate,
        unit: HKUnit
    ) async throws -> [HealthKitQuantityPoint] {
        switch sport {
        case .cycling:
            return try await quantitySamples(.cyclingCadence, predicate: predicate, unit: unit)
        case .running, .hiking, .walking:
            return try await stepCadenceSamples(predicate: predicate)
        default:
            return []
        }
    }

    private func powerSamples(
        for sport: HealthKitSportKind,
        predicate: NSPredicate
    ) async throws -> [HealthKitQuantityPoint] {
        switch sport {
        case .cycling:
            return try await quantitySamples(.cyclingPower, predicate: predicate, unit: .watt())
        case .running:
            return try await quantitySamples(.runningPower, predicate: predicate, unit: .watt())
        default:
            return []
        }
    }

    private func quantitySamples(
        _ identifier: HKQuantityTypeIdentifier,
        predicate: NSPredicate,
        unit: HKUnit
    ) async throws -> [HealthKitQuantityPoint] {
        let raw = try await rawQuantitySamples(identifier, predicate: predicate)
        return raw.map { HealthKitSDKConverter.quantityPoint(from: $0, unit: unit) }
    }

    private func stepCadenceSamples(predicate: NSPredicate) async throws -> [HealthKitQuantityPoint] {
        let raw = try await rawQuantitySamples(.stepCount, predicate: predicate)
        return raw.compactMap(HealthKitSDKConverter.cadencePoint(fromStepSample:))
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
