import Foundation

/// Pure GPS distance and elevation gain calculations mirroring `packages/domain/src/activity/`.
public enum HealthKitMetrics {
    private static let earthRadiusM = 6_371_008.8
    private static let gpsMinStepM = 5.0
    private static let gpsElevationWindowS = 60.0
    private static let gpsElevationHysteresisM = 5.0

    /// Great-circle distance in metres between two WGS84 points (haversine).
    public static func haversineMetres(lat1: Double, lng1: Double, lat2: Double, lng2: Double) -> Double {
        let radians = Double.pi / 180.0
        let deltaLat = (lat2 - lat1) * radians
        let deltaLng = (lng2 - lng1) * radians
        let sinLat = sin(deltaLat / 2.0)
        let sinLng = sin(deltaLng / 2.0)
        let term = sinLat * sinLat + cos(lat1 * radians) * cos(lat2 * radians) * sinLng * sinLng
        return 2.0 * earthRadiusM * asin(min(1.0, sqrt(term)))
    }

    /// Cumulative GPS distance with a 5 m anchor filter to suppress standing-still jitter.
    public static func gpsDistanceMetres(locations: [HealthKitLocationPoint]) -> Double? {
        let valid = locations.filter(isValidCoordinate).sorted { $0.timestamp < $1.timestamp }
        guard valid.count >= 2 else { return nil }
        var total = 0.0
        var anchor = valid[0]
        for point in valid.dropFirst() {
            let step = haversineMetres(
                lat1: anchor.latitude, lng1: anchor.longitude, lat2: point.latitude, lng2: point.longitude)
            if step >= gpsMinStepM {
                total += step
                anchor = point
            }
        }
        return total > 0 ? total : nil
    }

    /// Elevation gain derived from a stream's altitude column with centred moving average + hysteresis.
    public static func elevationGainMetres(from stream: ActivityStreamPayload) -> Double? {
        guard let altitude = stream.altitude, let filled = fillGaps(time: stream.time, column: altitude) else {
            return nil
        }
        let smoothed = smoothAltitude(time: stream.time, altitude: filled, windowS: gpsElevationWindowS)
        return gainWithHysteresis(smoothed, hysteresisM: gpsElevationHysteresisM)
    }

    static func isValidCoordinate(_ point: HealthKitLocationPoint) -> Bool {
        point.horizontalAccuracy >= 0 && point.latitude.isFinite && point.longitude.isFinite
            && (-90...90).contains(point.latitude) && (-180...180).contains(point.longitude)
    }

    private static func fillGaps(time: [Double], column: [Double?]) -> [Double]? {
        let known = column.indices.filter { column[$0] != nil }
        guard let firstKnown = known.first else { return nil }
        var filled = Array(repeating: 0.0, count: column.count)
        var cursor = 0
        for index in column.indices {
            while cursor + 1 < known.count && known[cursor + 1] <= index { cursor += 1 }
            let lower = known[cursor]
            let upper = cursor + 1 < known.count ? known[cursor + 1] : nil
            if index <= lower || upper == nil {
                filled[index] = column[lower] ?? column[firstKnown] ?? 0
            } else if let upper, let lowVal = column[lower], let highVal = column[upper] {
                let fraction = (time[index] - time[lower]) / (time[upper] - time[lower])
                filled[index] = lowVal + fraction * (highVal - lowVal)
            }
        }
        return filled
    }

    private static func smoothAltitude(time: [Double], altitude: [Double], windowS: Double) -> [Double] {
        let half = windowS / 2.0
        var smoothed: [Double] = []
        smoothed.reserveCapacity(time.count)
        var lower = 0
        var upper = 0
        var sum = 0.0
        for index in time.indices {
            let current = time[index]
            while upper < time.count && time[upper] <= current + half {
                sum += altitude[upper]
                upper += 1
            }
            while time[lower] < current - half {
                sum -= altitude[lower]
                lower += 1
            }
            smoothed.append(sum / Double(upper - lower))
        }
        return smoothed
    }

    private static func gainWithHysteresis(_ altitude: [Double], hysteresisM: Double) -> Double {
        guard let first = altitude.first else { return 0 }
        var state = HysteresisState(reference: first, low: first, high: first)
        for value in altitude {
            state.step(value: value, hysteresisM: hysteresisM)
        }
        return state.gainM
    }

    private struct HysteresisState {
        var gainM = 0.0
        var reference: Double
        var low: Double
        var high: Double
        var ascending: Bool?

        mutating func step(value: Double, hysteresisM: Double) {
            if ascending == nil {
                low = min(low, value)
                high = max(high, value)
                if value - low >= hysteresisM && value > low {
                    gainM += value - low
                    reference = value
                    ascending = true
                } else if high - value >= hysteresisM && high > value {
                    reference = value
                    ascending = false
                }
                return
            }
            let delta = value - reference
            if delta > 0 && (ascending == true || delta >= hysteresisM) {
                gainM += delta
                reference = value
                ascending = true
            } else if delta < 0 && (ascending == false || -delta >= hysteresisM) {
                reference = value
                ascending = false
            }
        }
    }
}
