import Foundation

/// Output of mapping a HealthKit workout and its associated samples into Enduva's activity + stream contracts.
public struct MappedHealthKitWorkout: Equatable, Sendable {
    public let activity: ActivityData
    public let stream: ActivityStreamPayload?
    public let expectedRoute: Bool
    public let hasRoute: Bool
    public let hasHeartRate: Bool
    public let routePointCount: Int
    public let heartRateSampleCount: Int
}

/// Pure mapper from HealthKit workout snapshots to `ActivityData` and `ActivityStreamPayload`.
public enum HealthKitWorkoutMapper {
    public static let maxLaps = HealthKitLapMapper.maxLaps

    /// Maps a workout snapshot into Enduva contracts, returning `nil` if the workout is unsupported or was written
    /// by Enduva itself.
    public static func map(
        record: HealthKitWorkoutRecord,
        samples: HealthKitWorkoutSamples,
        includeWalkingAsHike: Bool = false
    ) -> MappedHealthKitWorkout? {
        guard !record.isEnduvaOriginated else { return nil }
        guard let (sport, subType) = mapSport(record, includeWalkingAsHike: includeWalkingAsHike) else {
            return nil
        }

        let stream = HealthKitStreamBuilder.build(
            startedAt: record.startedAt, endedAt: record.endedAt, samples: samples)
        let heartRates = samples.heartRateBpm.map(\.value).filter { $0.isFinite && (0...300).contains($0) }
        let activity = buildActivity(
            ActivityBuildContext(
                record: record, sport: sport, subType: subType, samples: samples, stream: stream,
                heartRates: heartRates))

        let routeCount = stream?.lat?.compactMap(\.self).count ?? 0
        // Other sports (padel, HIIT …) mostly have no route: a missing one is never reported as delayed.
        let expectedRoute = !record.isIndoor && sport != .swim_pool && sport != .other
        return MappedHealthKitWorkout(
            activity: activity,
            stream: stream,
            expectedRoute: expectedRoute,
            hasRoute: routeCount >= 2,
            hasHeartRate: !heartRates.isEmpty,
            routePointCount: routeCount,
            heartRateSampleCount: heartRates.count
        )
    }

    private struct ActivityBuildContext {
        let record: HealthKitWorkoutRecord
        let sport: ActivitySport
        let subType: String?
        let samples: HealthKitWorkoutSamples
        let stream: ActivityStreamPayload?
        let heartRates: [Double]
    }

    private static func buildActivity(_ ctx: ActivityBuildContext) -> ActivityData {
        let elapsedS = clamp(
            max(ctx.record.activeDurationS, max(0, ctx.record.endedAt.timeIntervalSince(ctx.record.startedAt))),
            range: 0...1e7)
        let movingS = computeMovingTime(record: ctx.record, elapsedS: elapsedS)
        let distanceM = computeDistance(record: ctx.record, samples: ctx.samples)
        let avgCadence = average(
            ctx.samples.cadencePerMin.map(\.value).filter { $0.isFinite && (0...1000).contains($0) })
        let energy = ctx.record.totalEnergyKcal.flatMap { value in
            value.isFinite && (0...1e5).contains(value) ? value : nil
        }
        return ActivityData(
            sport: ctx.sport,
            subType: ctx.subType,
            startedAt: ctx.record.startedAt,
            timeZone: sanitizeTimeZone(ctx.record.timeZoneIdentifier),
            durationS: elapsedS,
            movingTimeS: movingS,
            distanceM: distanceM,
            elevationGainM: computeElevation(record: ctx.record, stream: ctx.stream),
            avgHeartRate: average(ctx.heartRates),
            maxHeartRate: ctx.heartRates.max(),
            avgSpeedMps: computeAvgSpeed(record: ctx.record, distanceM: distanceM, activeS: movingS ?? elapsedS),
            maxSpeedMps: computeMaxSpeed(samples: ctx.samples),
            avgCadence: avgCadence,
            energyKcal: energy,
            source: .healthkit,
            externalId: ctx.record.id.uuidString.lowercased(),
            device: sanitizeDevice(ctx.record.deviceName),
            laps: HealthKitLapMapper.mapLaps(record: ctx.record, sport: ctx.sport, samples: ctx.samples)
        )
    }

    private static func mapSport(
        _ record: HealthKitWorkoutRecord,
        includeWalkingAsHike: Bool
    ) -> (ActivitySport, String?)? {
        switch record.sportKind {
        case .running:
            return (.run, record.isIndoor ? "indoor" : nil)
        case .cycling:
            return (.ride, record.isIndoor ? "indoor" : nil)
        case .hiking:
            return (.hike, nil)
        case .walking:
            return includeWalkingAsHike ? (.hike, "walking") : nil
        case .swimming(let location):
            switch location {
            case .pool:
                return (.swim_pool, nil)
            case .openWater:
                return (.swim_open_water, nil)
            case .unknown:
                return (record.lapLengthM != nil || record.isIndoor) ? (.swim_pool, nil) : (.swim_open_water, nil)
            }
        case .strength:
            return nil
        case .other(let subType):
            return (.other, subType)
        }
    }

    private static func computeMovingTime(record: HealthKitWorkoutRecord, elapsedS: Double) -> Double? {
        if record.activeDurationS.isFinite, record.activeDurationS > 0, record.activeDurationS <= elapsedS {
            return record.activeDurationS
        }
        let pausedS = HealthKitLapMapper.pausedDuration(events: record.events, endedAt: record.endedAt)
        guard pausedS > 0 else { return nil }
        return max(0, elapsedS - pausedS)
    }

    private static func computeDistance(
        record: HealthKitWorkoutRecord,
        samples: HealthKitWorkoutSamples
    ) -> Double? {
        if let total = record.totalDistanceM, total.isFinite, total > 0, total <= 1e8 {
            return total
        }
        let summed = samples.distanceMeters.reduce(0.0) { partial, point in
            point.value.isFinite && point.value > 0 ? partial + point.value : partial
        }
        if summed > 0, summed <= 1e8 { return summed }
        if let gps = HealthKitMetrics.gpsDistanceMetres(locations: samples.locations), gps <= 1e8 {
            return gps
        }
        return nil
    }

    private static func computeElevation(record: HealthKitWorkoutRecord, stream: ActivityStreamPayload?) -> Double? {
        if let ascended = record.elevationAscendedM, ascended.isFinite, (0...1e8).contains(ascended) {
            return ascended
        }
        if let stream, let derived = HealthKitMetrics.elevationGainMetres(from: stream),
            derived.isFinite, (0...1e8).contains(derived)
        {
            return derived
        }
        return nil
    }

    private static func computeAvgSpeed(
        record: HealthKitWorkoutRecord,
        distanceM: Double?,
        activeS: Double
    ) -> Double? {
        if let speed = record.averageSpeedMps, speed.isFinite, (0...1000).contains(speed) {
            return speed
        }
        guard let distanceM, distanceM > 0, activeS > 0 else { return nil }
        let derived = distanceM / activeS
        return derived.isFinite && (0...1000).contains(derived) ? derived : nil
    }

    private static func computeMaxSpeed(samples: HealthKitWorkoutSamples) -> Double? {
        let sensorSpeeds = samples.speedMps.map(\.value).filter { $0.isFinite && (0...1000).contains($0) }
        let locationSpeeds = samples.locations.compactMap(\.speed).filter { $0.isFinite && (0...1000).contains($0) }
        return (sensorSpeeds + locationSpeeds).max()
    }

    private static func average(_ values: [Double]) -> Double? {
        guard !values.isEmpty else { return nil }
        return values.reduce(0, +) / Double(values.count)
    }

    private static func clamp(_ value: Double, range: ClosedRange<Double>) -> Double {
        guard value.isFinite else { return range.lowerBound }
        return min(max(value, range.lowerBound), range.upperBound)
    }

    private static func sanitizeTimeZone(_ identifier: String) -> String {
        let trimmed = identifier.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 64 else { return "UTC" }
        return trimmed
    }

    private static func sanitizeDevice(_ name: String?) -> String? {
        guard let name else { return nil }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        return String(trimmed.prefix(200))
    }
}
