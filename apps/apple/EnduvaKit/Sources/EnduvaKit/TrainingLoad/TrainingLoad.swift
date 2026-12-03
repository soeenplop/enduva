import Foundation

/// One day of the training-load series (ADR-0006): the day's load and fitness (CTL), fatigue (ATL) and form (TSB).
public struct TrainingLoadDay: Equatable, Sendable {
    /// The first instant of the local day.
    public var date: Date
    public var load: Double
    public var ctl: Double
    public var atl: Double
    public var tsb: Double

    public init(date: Date, load: Double, ctl: Double, atl: Double, tsb: Double) {
        self.date = date
        self.load = load
        self.ctl = ctl
        self.atl = atl
        self.tsb = tsb
    }
}

/// The load of one week (per the calendar's weeks), for the weekly bars.
public struct TrainingLoadWeek: Equatable, Sendable {
    public var start: Date
    public var load: Double
}

/// A load method (ADR-0006) and whether its threshold is set by the user, estimated or missing.
public struct LoadMethodStatus: Equatable, Sendable {
    public enum Method: String, CaseIterable, Sendable { case hrtss, rtss, stss, srpe }
    public enum Source: Equatable, Sendable { case user, estimated, missing, notNeeded }

    public var method: Method
    public var source: Source
}

/// What the training-load screen shows: the series (oldest first), whether the server is still recomputing it and
/// the load methods' threshold status.
public struct TrainingLoadSnapshot: Equatable, Sendable {
    public var days: [TrainingLoadDay]
    public var pending: Bool
    public var methods: [LoadMethodStatus]

    public init(days: [TrainingLoadDay], pending: Bool, methods: [LoadMethodStatus]) {
        self.days = days
        self.pending = pending
        self.methods = methods
    }

    /// The days with any load or fitness: before the first session the series is empty.
    public var isEmpty: Bool { days.allSatisfy { $0.load == 0 && $0.ctl == 0 && $0.atl == 0 } }
}

/// The ranges the chart offers; the app loads the longest once and filters.
public enum TrainingLoadRange: String, CaseIterable, Sendable {
    case sixWeeks, threeMonths, oneYear

    /// The first day of the range that ends on `today` (inclusive).
    public func start(endingOn today: Date, calendar: Calendar) -> Date {
        let end = calendar.startOfDay(for: today)
        let start =
            switch self {
            case .sixWeeks: calendar.date(byAdding: .day, value: -41, to: end)
            case .threeMonths: calendar.date(byAdding: .month, value: -3, to: end)
            case .oneYear: calendar.date(byAdding: .year, value: -1, to: end)
            }
        return start ?? end
    }

    /// The days of `days` inside the range ending on `today`.
    public func filter(_ days: [TrainingLoadDay], endingOn today: Date, calendar: Calendar) -> [TrainingLoadDay] {
        let start = start(endingOn: today, calendar: calendar)
        let end = calendar.startOfDay(for: today)
        return days.filter { $0.date >= start && $0.date <= end }
    }
}

public enum TrainingLoadShaping {
    /// The summed load per week, oldest first; weeks without a stored day are left out.
    public static func weekly(_ days: [TrainingLoadDay], calendar: Calendar) -> [TrainingLoadWeek] {
        var sums: [Date: Double] = [:]
        for day in days {
            guard let start = calendar.dateInterval(of: .weekOfYear, for: day.date)?.start else { continue }
            sums[start, default: 0] += day.load
        }
        return sums.map { TrainingLoadWeek(start: $0.key, load: $0.value) }.sorted { $0.start < $1.start }
    }

    /// Each method's threshold status: hrTSS needs the LTHR, rTSS the threshold pace and sTSS the CSS; sRPE needs
    /// only the session's RPE. `values` holds the known thresholds by API key.
    public static func methods(values: [String: Double], estimated: Set<String>) -> [LoadMethodStatus] {
        LoadMethodStatus.Method.allCases.map { method in
            let key: String? =
                switch method {
                case .hrtss: "lthr"
                case .rtss: "thresholdSpeedMps"
                case .stss: "cssMps"
                case .srpe: nil
                }
            guard let key else { return LoadMethodStatus(method: method, source: .notNeeded) }
            guard values[key] != nil else { return LoadMethodStatus(method: method, source: .missing) }
            return LoadMethodStatus(method: method, source: estimated.contains(key) ? .estimated : .user)
        }
    }

    /// A `yyyy-MM-dd` API date as the start of that day in `calendar`.
    public static func day(_ string: String, calendar: Calendar) -> Date? {
        let parts = string.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    /// `date`'s day in `calendar` as a `yyyy-MM-dd` API date.
    public static func apiDay(_ date: Date, calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}
