import Foundation

/// The activity list's rules, shared by the app and its tests: the sport filter, the order and the week's total.
public enum ActivityListing {
    /// The activities of `sport` (every sport when `nil`), newest first. Same start: the newer id first.
    public static func visible(_ items: [SyncItem<ActivityData>], sport: ActivitySport?) -> [SyncItem<ActivityData>] {
        items.filter { sport == nil || $0.payload.sport == sport }
            .sorted {
                ($0.payload.startedAt, $0.id.uuidString) > ($1.payload.startedAt, $1.id.uuidString)
            }
    }

    /// The distance of the activities started in the week (per `calendar`) that contains `date`.
    public static func weekDistanceM(_ items: [SyncItem<ActivityData>], containing date: Date, calendar: Calendar)
        -> Double
    {
        guard let week = calendar.dateInterval(of: .weekOfYear, for: date) else { return 0 }
        // Half-open: an activity starting at the next week's first instant belongs to that week.
        return items.filter { $0.payload.startedAt >= week.start && $0.payload.startedAt < week.end }
            .reduce(0) { $0 + ($1.payload.distanceM ?? 0) }
    }
}

extension ActivityData {
    /// The average speed: the stored one, else distance over moving (else elapsed) time.
    public var averageSpeedMps: Double? {
        if let avgSpeedMps, avgSpeedMps > 0 { return avgSpeedMps }
        let time = movingTimeS ?? durationS
        guard let distanceM, distanceM > 0, time > 0 else { return nil }
        return distanceM / time
    }
}

/// Metric units in the app's language, like the web (`de`: "14,2 km", `en`: "14.2 km"): no unit setting yet.
public enum ActivityFormat {
    static func isSwim(_ sport: ActivitySport) -> Bool { sport == .swim_pool || sport == .swim_open_water }

    /// Rides and other sports (padel, rowing …) show a speed in km/h, not a pace.
    public static func showsSpeed(_ sport: ActivitySport) -> Bool { sport == .ride || sport == .other }

    /// Kilometres with one decimal; a swim in whole metres.
    public static func distance(_ metres: Double, sport: ActivitySport, locale: Locale = .current) -> String {
        if isSwim(sport) {
            return Measurement(value: metres.rounded(), unit: UnitLength.meters)
                .formatted(.measurement(width: .abbreviated, usage: .asProvided).locale(locale))
        }
        return Measurement(value: metres / 1000, unit: UnitLength.kilometers)
            .formatted(
                .measurement(
                    width: .abbreviated, usage: .asProvided, numberFormatStyle: .number.precision(.fractionLength(1))
                ).locale(locale))
    }

    /// A stopwatch time: `1:05:48`, or `42:10` under an hour.
    public static func clock(_ seconds: Double) -> String {
        let total = Int(seconds.rounded())
        let (hours, minutes, secs) = (total / 3600, total % 3600 / 60, total % 60)
        let tail = String(format: "%02d", secs)
        return hours > 0 ? "\(hours):\(String(format: "%02d", minutes)):\(tail)" : "\(minutes):\(tail)"
    }

    /// Pace for runs and hikes (`4:38 min/km`) and swims (`1:55 min/100 m`), speed for rides and other sports
    /// (`30.4 km/h`).
    public static func pace(_ activity: ActivityData, locale: Locale = .current) -> String? {
        activity.averageSpeedMps.map { pace(speedMps: $0, sport: activity.sport, locale: locale) }
    }

    /// `speed` as `pace(_:locale:)` shows it for `sport`.
    public static func pace(speedMps speed: Double, sport: ActivitySport, locale: Locale = .current) -> String {
        if showsSpeed(sport) {
            return Measurement(value: speed * 3.6, unit: UnitSpeed.kilometersPerHour)
                .formatted(
                    .measurement(
                        width: .abbreviated, usage: .asProvided,
                        numberFormatStyle: .number.precision(.fractionLength(1))
                    ).locale(locale))
        }
        let unitM: Double = isSwim(sport) ? 100 : 1000
        return "\(clock(unitM / speed)) min/\(unitM == 1000 ? "km" : "100 m")"
    }

    /// An elevation gain in whole metres: `+145 m`.
    public static func elevation(_ metres: Double, locale: Locale = .current) -> String {
        "+" + distance(metres, sport: .swim_pool, locale: locale)
    }

    /// A heart rate in whole beats per minute.
    public static func heartRate(_ bpm: Double) -> String { "\(Int(bpm.rounded())) bpm" }
}
