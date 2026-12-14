import CoreLocation
import Foundation
import HealthKit

/// Converts Apple HealthKit SDK objects into Sendable value types (`HealthKitWorkoutRecord`, samples, and locations).
public enum HealthKitSDKConverter {
    struct RawWorkoutInput {
        let id: UUID
        let activityType: HKWorkoutActivityType
        let interval: DateInterval
        let activeDurationS: Double
        let metadata: [String: Any]
        let totalDistanceM: Double?
        let totalEnergyKcal: Double?
        let deviceName: String?
        let events: [HKWorkoutEvent]
        /// The app that saved the workout, e.g. a padel app (`HealthKitOtherSport`).
        var sourceName: String?
    }

    public static func workoutRecord(from workout: HKWorkout) -> HealthKitWorkoutRecord {
        let totalDistanceM = extractDistance(from: workout)
        let totalEnergyKcal = workout.statistics(for: HKQuantityType(.activeEnergyBurned))?
            .sumQuantity()?.doubleValue(for: .kilocalorie())
        let deviceName = workout.device?.name ?? workout.sourceRevision.source.name
        return makeWorkoutRecord(
            RawWorkoutInput(
                id: workout.uuid,
                activityType: workout.workoutActivityType,
                interval: DateInterval(start: workout.startDate, end: workout.endDate),
                activeDurationS: workout.duration,
                metadata: workout.metadata ?? [:],
                totalDistanceM: totalDistanceM,
                totalEnergyKcal: totalEnergyKcal,
                deviceName: deviceName,
                events: workout.workoutEvents ?? [],
                sourceName: workout.sourceRevision.source.name
            ))
    }

    static func makeWorkoutRecord(_ input: RawWorkoutInput) -> HealthKitWorkoutRecord {
        let isIndoor = (input.metadata[HKMetadataKeyIndoorWorkout] as? NSNumber)?.boolValue ?? false
        let timeZoneId = resolveTimeZone(input.metadata[HKMetadataKeyTimeZone] as? String)
        let elevationM = (input.metadata[HKMetadataKeyElevationAscended] as? HKQuantity)?.doubleValue(for: .meter())
        let avgSpeedMps = (input.metadata[HKMetadataKeyAverageSpeed] as? HKQuantity)?
            .doubleValue(for: HKUnit.meter().unitDivided(by: .second()))
        let lapLengthM = (input.metadata[HKMetadataKeyLapLength] as? HKQuantity)?.doubleValue(for: .meter())
        let isEnduva =
            input.metadata[HealthKitMetadataKeys.enduvaWorkoutId] != nil
            || input.metadata[HealthKitMetadataKeys.legacyEnduvaWorkoutId] != nil

        return HealthKitWorkoutRecord(
            id: input.id,
            sportKind: sportKind(for: input.activityType, metadata: input.metadata, sourceName: input.sourceName),
            isIndoor: isIndoor,
            startedAt: input.interval.start,
            endedAt: input.interval.end,
            activeDurationS: input.activeDurationS,
            timeZoneIdentifier: timeZoneId,
            totalDistanceM: input.totalDistanceM,
            totalEnergyKcal: input.totalEnergyKcal,
            elevationAscendedM: elevationM,
            averageSpeedMps: avgSpeedMps,
            lapLengthM: lapLengthM,
            deviceName: input.deviceName,
            isEnduvaOriginated: isEnduva,
            events: input.events.compactMap(workoutEvent(from:))
        )
    }

    public static func locationPoint(from location: CLLocation) -> HealthKitLocationPoint {
        HealthKitLocationPoint(
            timestamp: location.timestamp,
            latitude: location.coordinate.latitude,
            longitude: location.coordinate.longitude,
            altitude: location.verticalAccuracy >= 0 ? location.altitude : nil,
            speed: location.speed >= 0 ? location.speed : nil,
            horizontalAccuracy: location.horizontalAccuracy,
            verticalAccuracy: location.verticalAccuracy
        )
    }

    public static func quantityPoint(from sample: HKQuantitySample, unit: HKUnit) -> HealthKitQuantityPoint {
        HealthKitQuantityPoint(
            startDate: sample.startDate,
            endDate: sample.endDate,
            value: sample.quantity.doubleValue(for: unit)
        )
    }

    public static func cadencePoint(fromStepSample sample: HKQuantitySample) -> HealthKitQuantityPoint? {
        let durationMin = sample.endDate.timeIntervalSince(sample.startDate) / 60.0
        guard durationMin > 0 else { return nil }
        let steps = sample.quantity.doubleValue(for: .count())
        return HealthKitQuantityPoint(
            startDate: sample.startDate,
            endDate: sample.endDate,
            value: steps / durationMin
        )
    }

    private static func sportKind(
        for activityType: HKWorkoutActivityType,
        metadata: [String: Any],
        sourceName: String?
    ) -> HealthKitSportKind {
        switch activityType {
        case .running:
            return .running
        case .cycling:
            return .cycling
        case .hiking:
            return .hiking
        case .walking:
            return .walking
        case .swimming:
            let raw = (metadata[HKMetadataKeySwimmingLocationType] as? NSNumber)?.intValue
            let location: HealthKitSwimmingLocation =
                switch raw.flatMap(HKWorkoutSwimmingLocationType.init(rawValue:)) {
                case .pool: .pool
                case .openWater: .openWater
                default: .unknown
                }
            return .swimming(location)
        default:
            if HealthKitOtherSport.strengthTypes.contains(activityType) { return .strength }
            let label = (metadata[HKMetadataKeyWorkoutBrandName] as? String) ?? sourceName
            return .other(HealthKitOtherSport.slug(for: activityType, label: label))
        }
    }

    private static func extractDistance(from workout: HKWorkout) -> Double? {
        let distanceTypes: [HKQuantityTypeIdentifier] = [
            .distanceWalkingRunning, .distanceCycling, .distanceSwimming,
        ]
        for identifier in distanceTypes {
            if let sum = workout.statistics(for: HKQuantityType(identifier))?.sumQuantity()?.doubleValue(for: .meter()),
                sum > 0
            {
                return sum
            }
        }
        return nil
    }

    private static func workoutEvent(from event: HKWorkoutEvent) -> HealthKitWorkoutEvent? {
        let kind: HealthKitWorkoutEvent.Kind
        switch event.type {
        case .lap: kind = .lap
        case .segment: kind = .segment
        case .pause, .motionPaused: kind = .pause
        case .resume, .motionResumed: kind = .resume
        default: return nil
        }
        let metadata = event.metadata ?? [:]
        let lapLength = (metadata[HKMetadataKeyLapLength] as? HKQuantity)?.doubleValue(for: .meter())
        return HealthKitWorkoutEvent(
            kind: kind,
            startDate: event.dateInterval.start,
            endDate: event.dateInterval.end,
            distanceM: nil,
            lapLengthM: lapLength
        )
    }

    /// Builds a source-scoped time-range predicate used only when a workout has no directly associated samples. Returns
    /// `nil` without a source (the raw workout is gone), so the fallback never matches samples by time alone.
    public static func scopedFallbackPredicate(
        startDate: Date,
        endDate: Date,
        source: HKSource?
    ) -> NSPredicate? {
        guard let source else { return nil }
        let timePredicate = HKQuery.predicateForSamples(withStart: startDate, end: endDate, options: .strictStartDate)
        let sourcePredicate = HKQuery.predicateForObjects(from: source)
        return NSCompoundPredicate(andPredicateWithSubpredicates: [timePredicate, sourcePredicate])
    }

    /// Keeps only fallback samples recorded by the workout's device, so overlapping watch/phone recordings are never
    /// mixed. When the workout's device is known, samples without device metadata are rejected too.
    public static func filterFallbackSamples(
        _ samples: [HKQuantitySample],
        expectedDevice: HKDevice?
    ) -> [HKQuantitySample] {
        guard let expectedDevice else { return samples }
        return samples.filter { $0.device == expectedDevice }
    }

    private static func resolveTimeZone(_ identifier: String?) -> String {
        if let identifier, TimeZone(identifier: identifier) != nil {
            return identifier
        }
        return TimeZone.current.identifier
    }
}
