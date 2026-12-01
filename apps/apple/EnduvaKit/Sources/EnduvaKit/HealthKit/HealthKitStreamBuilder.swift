import Foundation

/// Builds a validated `enduva-stream-1` payload (1 Hz or down-strided for ultra-long events) from HealthKit samples.
public enum HealthKitStreamBuilder {
    private struct BucketContext {
        let startedAt: Date
        let stride: Int

        func offset(for date: Date) -> Int? {
            let raw = date.timeIntervalSince(startedAt)
            guard raw.isFinite, raw <= 1e7 else { return nil }
            let clamped = max(0, Int(floor(raw)))
            return (clamped / stride) * stride
        }
    }

    private struct Bucket {
        var lat: Double?
        var lng: Double?
        var altitude: Double?
        var distance: Double?
        var heartRateSum = 0.0
        var heartRateCount = 0
        var speed: Double?
        var cadenceSum = 0.0
        var cadenceCount = 0
        var powerSum = 0.0
        var powerCount = 0

        var hasAnyValue: Bool {
            lat != nil || altitude != nil || distance != nil || heartRateCount > 0 || speed != nil
                || cadenceCount > 0 || powerCount > 0
        }
    }

    /// Converts workout samples into an `ActivityStreamPayload`, or `nil` when no valid sensor samples exist.
    public static func build(
        startedAt: Date,
        endedAt: Date,
        samples: HealthKitWorkoutSamples
    ) -> ActivityStreamPayload? {
        let elapsed = max(0, endedAt.timeIntervalSince(startedAt))
        let stride = max(1, Int(ceil(elapsed / Double(ActivityStreamPayload.maxSamples - 1))))
        let context = BucketContext(startedAt: startedAt, stride: stride)
        var buckets: [Int: Bucket] = [:]

        addLocations(samples.locations, context: context, into: &buckets)
        addCumulativeDistance(samples.distanceMeters, context: context, into: &buckets)
        addSeries(samples.heartRateBpm, context: context, range: 0...300, into: &buckets) {
            $0.heartRateSum += $1
            $0.heartRateCount += 1
        }
        addSortedSeries(samples.speedMps, context: context, range: 0...1000, into: &buckets) {
            $0.speed = $1
        }
        addSeries(samples.cadencePerMin, context: context, range: 0...1000, into: &buckets) {
            $0.cadenceSum += $1
            $0.cadenceCount += 1
        }
        addSeries(samples.powerWatts, context: context, range: 0...10_000, into: &buckets) {
            $0.powerSum += $1
            $0.powerCount += 1
        }

        let sortedKeys = buckets.keys.filter { buckets[$0]?.hasAnyValue == true }.sorted()
        guard !sortedKeys.isEmpty else { return nil }
        return assemble(keys: Array(sortedKeys.prefix(ActivityStreamPayload.maxSamples)), buckets: buckets)
    }

    private static func addLocations(
        _ locations: [HealthKitLocationPoint],
        context: BucketContext,
        into buckets: inout [Int: Bucket]
    ) {
        for point in locations.sorted(by: { $0.timestamp < $1.timestamp }) {
            guard HealthKitMetrics.isValidCoordinate(point), let offset = context.offset(for: point.timestamp) else {
                continue
            }
            var bucket = buckets[offset, default: Bucket()]
            bucket.lat = point.latitude
            bucket.lng = point.longitude
            if let alt = point.altitude, point.verticalAccuracy >= 0, alt.isFinite, (-1000...10_000).contains(alt) {
                bucket.altitude = alt
            }
            if let speed = point.speed, speed.isFinite, (0...1000).contains(speed), bucket.speed == nil {
                bucket.speed = speed
            }
            buckets[offset] = bucket
        }
    }

    private static func addCumulativeDistance(
        _ samples: [HealthKitQuantityPoint],
        context: BucketContext,
        into buckets: inout [Int: Bucket]
    ) {
        var running = 0.0
        for sample in samples.sorted(by: { $0.endDate < $1.endDate }) {
            guard sample.value.isFinite, sample.value >= 0, let offset = context.offset(for: sample.endDate) else {
                continue
            }
            running += sample.value
            guard running <= 1e8 else { break }
            var bucket = buckets[offset, default: Bucket()]
            bucket.distance = max(bucket.distance ?? 0, running)
            buckets[offset] = bucket
        }
    }

    private static func addSeries(
        _ samples: [HealthKitQuantityPoint],
        context: BucketContext,
        range: ClosedRange<Double>,
        into buckets: inout [Int: Bucket],
        accumulate: (inout Bucket, Double) -> Void
    ) {
        for sample in samples {
            guard sample.value.isFinite, range.contains(sample.value),
                let offset = context.offset(for: sample.startDate)
            else { continue }
            var bucket = buckets[offset, default: Bucket()]
            accumulate(&bucket, sample.value)
            buckets[offset] = bucket
        }
    }

    private static func addSortedSeries(
        _ samples: [HealthKitQuantityPoint],
        context: BucketContext,
        range: ClosedRange<Double>,
        into buckets: inout [Int: Bucket],
        assign: (inout Bucket, Double) -> Void
    ) {
        for sample in samples.sorted(by: { $0.startDate < $1.startDate }) {
            guard sample.value.isFinite, range.contains(sample.value),
                let offset = context.offset(for: sample.startDate)
            else { continue }
            var bucket = buckets[offset, default: Bucket()]
            assign(&bucket, sample.value)
            buckets[offset] = bucket
        }
    }

    private static func assemble(keys: [Int], buckets: [Int: Bucket]) -> ActivityStreamPayload? {
        let time = keys.map(Double.init)
        let latCol = optionalColumn(keys.map { buckets[$0]?.lat })
        let lngCol = optionalColumn(keys.map { buckets[$0]?.lng })
        let hasCoords = latCol != nil && lngCol != nil

        var lastDist = 0.0
        let rawDist: [Double?] = keys.map { key in
            guard let dist = buckets[key]?.distance else { return nil }
            lastDist = max(lastDist, dist)
            return lastDist
        }

        let payload = ActivityStreamPayload(
            time: time,
            lat: hasCoords ? latCol : nil,
            lng: hasCoords ? lngCol : nil,
            altitude: optionalColumn(keys.map { buckets[$0]?.altitude }),
            distance: optionalColumn(rawDist),
            heartRate: optionalColumn(
                keys.map { key in
                    guard let bucket = buckets[key], bucket.heartRateCount > 0 else { return nil }
                    return bucket.heartRateSum / Double(bucket.heartRateCount)
                }),
            speed: optionalColumn(keys.map { buckets[$0]?.speed }),
            cadence: optionalColumn(
                keys.map { key in
                    guard let bucket = buckets[key], bucket.cadenceCount > 0 else { return nil }
                    return bucket.cadenceSum / Double(bucket.cadenceCount)
                }),
            power: optionalColumn(
                keys.map { key in
                    guard let bucket = buckets[key], bucket.powerCount > 0 else { return nil }
                    return bucket.powerSum / Double(bucket.powerCount)
                })
        )
        return payload.isValid ? payload : nil
    }

    private static func optionalColumn(_ values: [Double?]) -> [Double?]? {
        values.contains { $0 != nil } ? values : nil
    }
}
