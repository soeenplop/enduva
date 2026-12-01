import Foundation

/// Maps HealthKit workout events into Enduva laps (device laps, auto-km splits, pool lengths) and pause durations.
enum HealthKitLapMapper {
    static let maxLaps = 1000

    static func pausedDuration(events: [HealthKitWorkoutEvent], endedAt: Date) -> Double {
        var total = 0.0
        var pauseStart: Date?
        for event in events.sorted(by: { $0.startDate < $1.startDate }) {
            switch event.kind {
            case .pause:
                if pauseStart == nil { pauseStart = event.startDate }
            case .resume:
                if let start = pauseStart {
                    total += max(0, event.startDate.timeIntervalSince(start))
                    pauseStart = nil
                }
            case .lap, .segment:
                break
            }
        }
        if let start = pauseStart {
            total += max(0, endedAt.timeIntervalSince(start))
        }
        return total
    }

    static func mapLaps(
        record: HealthKitWorkoutRecord,
        sport: ActivitySport,
        samples: HealthKitWorkoutSamples
    ) -> [ActivityLap] {
        let lapEvents = record.events
            .filter { $0.kind == .lap || $0.kind == .segment }
            .sorted { $0.startDate < $1.startDate }
            .prefix(maxLaps)

        var result: [ActivityLap] = []
        result.reserveCapacity(lapEvents.count)
        for (index, event) in lapEvents.enumerated() {
            let startOffset = clamp(event.startDate.timeIntervalSince(record.startedAt), range: 0...1e7)
            let duration = clamp(event.endDate.timeIntervalSince(event.startDate), range: 0...1e7)
            let distance = lapDistance(event: event, record: record, sport: sport, samples: samples)
            let kind = lapKind(event: event, sport: sport, distanceM: distance)
            let lapHR = averageHeartRate(samples: samples.heartRateBpm, start: event.startDate, end: event.endDate)
            let speedMps = lapSpeed(distance: distance, duration: duration)
            result.append(
                ActivityLap(
                    index: index,
                    kind: kind,
                    startOffsetS: startOffset,
                    durationS: duration,
                    distanceM: distance,
                    avgHeartRate: lapHR,
                    avgSpeedMps: speedMps
                ))
        }
        return result
    }

    private static func lapSpeed(distance: Double?, duration: Double) -> Double? {
        guard let distance, distance > 0, duration > 0 else { return nil }
        let value = distance / duration
        return value.isFinite && (0...1000).contains(value) ? value : nil
    }

    private static func lapKind(
        event: HealthKitWorkoutEvent,
        sport: ActivitySport,
        distanceM: Double?
    ) -> ActivityLapKind {
        if sport == .swim_pool { return .pool_length }
        if event.kind == .segment, let distanceM, (950...1050).contains(distanceM) {
            return .auto_km
        }
        return .device_lap
    }

    private static func lapDistance(
        event: HealthKitWorkoutEvent,
        record: HealthKitWorkoutRecord,
        sport: ActivitySport,
        samples: HealthKitWorkoutSamples
    ) -> Double? {
        if let dist = event.distanceM, dist.isFinite, (0...1e8).contains(dist) {
            return dist
        }
        if sport == .swim_pool, let length = event.lapLengthM ?? record.lapLengthM,
            length.isFinite, (0...1e8).contains(length)
        {
            return length
        }
        let intervalDist = samples.distanceMeters
            .filter { $0.startDate >= event.startDate && $0.endDate <= event.endDate }
            .reduce(0.0) { partial, point in
                point.value.isFinite && point.value > 0 ? partial + point.value : partial
            }
        return intervalDist > 0 && intervalDist <= 1e8 ? intervalDist : nil
    }

    private static func averageHeartRate(
        samples: [HealthKitQuantityPoint],
        start: Date,
        end: Date
    ) -> Double? {
        let values =
            samples
            .filter { $0.startDate >= start && $0.startDate <= end }
            .map(\.value)
            .filter { $0.isFinite && (0...300).contains($0) }
        guard !values.isEmpty else { return nil }
        return values.reduce(0, +) / Double(values.count)
    }

    private static func clamp(_ value: Double, range: ClosedRange<Double>) -> Double {
        guard value.isFinite else { return range.lowerBound }
        return min(max(value, range.lowerBound), range.upperBound)
    }
}
