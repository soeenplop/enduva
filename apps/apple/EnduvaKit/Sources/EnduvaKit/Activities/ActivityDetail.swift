import Foundation

/// A point of an activity's route, in degrees.
public struct RoutePoint: Equatable, Sendable {
    public var latitude: Double
    public var longitude: Double

    public init(latitude: Double, longitude: Double) {
        self.latitude = latitude
        self.longitude = longitude
    }
}

/// What `GET /v1/activities/{id}` derives from an activity's stream (ADR-0003): the route, the per-channel preview the
/// server already downsampled (LTTB, ≤ 500 points each) and the 1 km splits the server computed, as on the web.
public struct ActivityStreamPreview: Equatable, Sendable {
    /// One preview channel: parallel `time` (seconds from the start) and `values` columns, SI units.
    public struct Channel: Equatable, Sendable {
        public var time: [Double]
        public var values: [Double]

        public init(time: [Double], values: [Double]) {
            self.time = time
            self.values = values
        }
    }

    /// One 1 km split; the last one may be shorter.
    public struct Split: Equatable, Sendable {
        public var index: Int
        public var elapsedS: Double
        public var movingS: Double
        public var distanceM: Double
        public var avgHeartRate: Double?

        public init(index: Int, elapsedS: Double, movingS: Double, distanceM: Double, avgHeartRate: Double?) {
            self.index = index
            self.elapsedS = elapsedS
            self.movingS = movingS
            self.distanceM = distanceM
            self.avgHeartRate = avgHeartRate
        }
    }

    public var route: [RoutePoint]
    /// Keyed by stream channel (`speed`, `heartRate`, `altitude`, …).
    public var channels: [String: Channel]
    public var splits: [Split]

    public init(route: [RoutePoint], channels: [String: Channel], splits: [Split]) {
        self.route = route
        self.channels = channels
        self.splits = splits
    }
}

/// An encoded polyline (precision 5), as the API sends routes.
public enum Polyline {
    /// The points of `encoded`; stops at the first malformed value.
    public static func decode(_ encoded: String) -> [RoutePoint] {
        var bytes = encoded.utf8.makeIterator()
        var points: [RoutePoint] = []
        var lat = 0
        var lng = 0
        while let dLat = nextValue(&bytes), let dLng = nextValue(&bytes) {
            lat += dLat
            lng += dLng
            points.append(RoutePoint(latitude: Double(lat) / 1e5, longitude: Double(lng) / 1e5))
        }
        return points
    }

    private static func nextValue(_ bytes: inout String.UTF8View.Iterator) -> Int? {
        var result = 0
        var shift = 0
        while let byte = bytes.next() {
            let chunk = Int(byte) - 63
            guard chunk >= 0, shift < 32 else { return nil }
            result |= (chunk & 0x1F) << shift
            shift += 5
            if chunk < 0x20 { return result & 1 == 1 ? ~(result >> 1) : result >> 1 }
        }
        return nil
    }
}

/// One chartable series of the activity detail.
public struct ActivityChartSeries: Equatable, Sendable, Identifiable {
    public enum Kind: String, Sendable {
        /// Seconds per km (per 100 m for swims); faster is lower, so the axis is reversed.
        case pace
        /// km/h, for rides.
        case speed
        /// bpm.
        case heartRate
        /// Metres.
        case elevation
    }

    public struct Point: Equatable, Sendable {
        public var timeS: Double
        public var value: Double
    }

    public var kind: Kind
    public var points: [Point]
    public var id: Kind { kind }
}

extension ActivityChartSeries {
    public func samples(in domain: ClosedRange<Double>) -> [Point] {
        points.filter { domain.contains($0.timeS) }
    }

    // The web's limits (apps/web/src/activities/charts.ts): standing still or a GPS jump doesn't stretch the axis.
    private static let minSpeedForPaceMps = 0.3
    private static let minSwimSpeedMps = 0.1
    private static let maxPaceSPerKm = 1800.0
    private static let maxSwimPaceSPer100M = 600.0

    /// The charts of `preview`, in the web's order: pace or speed, heart rate, elevation. A series with fewer than two
    /// usable points is left out.
    public static func series(_ preview: ActivityStreamPreview, sport: ActivitySport) -> [ActivityChartSeries] {
        let channels = preview.channels
        let candidates = [
            channels["speed"].map { speedSeries($0, sport: sport) },
            channels["heartRate"].map {
                ActivityChartSeries(kind: .heartRate, points: points($0) { $0 > 0 && $0 <= 300 ? $0 : nil })
            },
            channels["altitude"].map { ActivityChartSeries(kind: .elevation, points: points($0) { $0 }) },
        ]
        return candidates.compactMap { $0 }.filter { $0.points.count >= 2 }
    }

    private static func speedSeries(_ channel: ActivityStreamPreview.Channel, sport: ActivitySport) -> Self {
        if ActivityFormat.showsSpeed(sport) {
            return Self(kind: .speed, points: points(channel) { $0 >= 0 ? $0 * 3.6 : nil })
        }
        let isSwim = ActivityFormat.isSwim(sport)
        let unitM = isSwim ? 100.0 : 1000
        let minSpeed = isSwim ? minSwimSpeedMps : minSpeedForPaceMps
        let maxPace = isSwim ? maxSwimPaceSPer100M : maxPaceSPerKm
        return Self(
            kind: .pace,
            points: points(channel) { speed in
                guard speed >= minSpeed else { return nil }
                let pace = unitM / speed
                return pace <= maxPace ? pace : nil
            })
    }

    /// The channel's finite points, mapped by `transform`, which drops a point by returning `nil`.
    private static func points(_ channel: ActivityStreamPreview.Channel, _ transform: (Double) -> Double?) -> [Point] {
        zip(channel.time, channel.values).compactMap { time, value in
            guard time.isFinite, value.isFinite, let mapped = transform(value) else { return nil }
            return Point(timeS: time, value: mapped)
        }
    }
}

/// A row of the splits table, as on the web: moving time (elapsed without any), and the speed over it.
public struct ActivitySplitRow: Equatable, Sendable, Identifiable {
    public var number: Int
    public var distanceM: Double
    public var timeS: Double
    public var speedMps: Double?
    public var avgHeartRate: Double?
    public var id: Int { number }

    public static func rows(_ splits: [ActivityStreamPreview.Split]) -> [ActivitySplitRow] {
        splits.map { split in
            let time = split.movingS > 0 ? split.movingS : split.elapsedS
            return ActivitySplitRow(
                number: split.index + 1, distanceM: split.distanceM, timeS: time,
                speedMps: time > 0 && split.distanceM > 0 ? split.distanceM / time : nil,
                avgHeartRate: split.avgHeartRate)
        }
    }
}

/// Per-activity training-load transparency (#699): value, active scale, method, estimate flag and thresholds used.
public struct ActivityLoadDetail: Equatable, Sendable {
    public struct AppliedThreshold: Equatable, Sendable {
        public var key: String
        public var value: Double
        public var isEstimate: Bool

        public init(key: String, value: Double, isEstimate: Bool) {
            self.key = key
            self.value = value
            self.isEstimate = isEstimate
        }
    }

    public var scale: TrainingLoadScale
    public var value: Double?
    public var method: String?
    public var intensityFactor: Double?
    public var isEstimate: Bool
    public var thresholds: [AppliedThreshold]

    public init(
        scale: TrainingLoadScale, value: Double?, method: String?, intensityFactor: Double? = nil,
        isEstimate: Bool = false, thresholds: [AppliedThreshold] = []
    ) {
        self.scale = scale
        self.value = value
        self.method = method
        self.intensityFactor = intensityFactor
        self.isEstimate = isEstimate
        self.thresholds = thresholds
    }
}

/// Server-derived enrichments of `GET /v1/activities/{id}`: stream preview (when a stream exists) and training load.
public struct ActivityServerDetail: Equatable, Sendable {
    public var streams: ActivityStreamPreview?
    public var trainingLoad: ActivityLoadDetail?

    public init(streams: ActivityStreamPreview? = nil, trainingLoad: ActivityLoadDetail? = nil) {
        self.streams = streams
        self.trainingLoad = trainingLoad
    }
}
