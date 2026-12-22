import Foundation

/// The training-load scale chosen by the user (`profiles.load_model`, #699): Banister's `TRIMP^exp` (default) or `TSS`.
public enum TrainingLoadScale: String, CaseIterable, Equatable, Sendable {
    case trimp, tss

    /// Maps an open API string (ADR-0008) onto a known scale, defaulting unknown values to `TRIMP^exp`.
    public init(apiValue: String) {
        self = apiValue == "tss" ? .tss : .trimp
    }

    /// The established unit symbol (`TRIMP` or `TSS`).
    public var unitName: String {
        switch self {
        case .trimp: "TRIMP"
        case .tss: "TSS"
        }
    }

    /// Default TSB bands of the scale (`+5 / −10` for TSS, `× 1.75` = `+8.75 / −17.5` for TRIMP^exp).
    public var defaultBands: TrainingLoadFormBands {
        switch self {
        case .trimp: TrainingLoadFormBands(fresh: 8.75, fatigued: -17.5)
        case .tss: TrainingLoadFormBands(fresh: 5, fatigued: -10)
        }
    }
}

/// TSB thresholds separating fresh, balanced and fatigued form on the active load model.
public struct TrainingLoadFormBands: Equatable, Sendable {
    public var fresh: Double
    public var fatigued: Double

    public init(fresh: Double, fatigued: Double) {
        self.fresh = fresh
        self.fatigued = fatigued
    }
}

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
    public enum Method: String, CaseIterable, Sendable { case trimp, hrtss, rtss, stss, srpe }
    public enum Source: Equatable, Sendable { case user, estimated, missing, notNeeded }

    public var method: Method
    public var source: Source

    public init(method: Method, source: Source) {
        self.method = method
        self.source = source
    }
}

/// What the training-load screen shows: the series (oldest first), whether the server is still recomputing it,
/// the active load scale and form bands, and the load methods' threshold status.
public struct TrainingLoadSnapshot: Equatable, Sendable {
    public var plannedLoads: [Date: Double] = [:]
    public var incompletePlan = false
    public var days: [TrainingLoadDay]
    public var pending: Bool
    public var methods: [LoadMethodStatus]
    public var scale: TrainingLoadScale
    public var formBands: TrainingLoadFormBands

    public init(
        days: [TrainingLoadDay], pending: Bool, methods: [LoadMethodStatus],
        scale: TrainingLoadScale = .trimp, formBands: TrainingLoadFormBands? = nil
    ) {
        self.days = days
        self.pending = pending
        self.methods = methods
        self.scale = scale
        self.formBands = formBands ?? scale.defaultBands
    }

    /// The days with any load or fitness: before the first session the series is empty.
    public var isEmpty: Bool { days.allSatisfy { $0.load == 0 && $0.ctl == 0 && $0.atl == 0 } }
}

/// The ranges the chart offers; the app loads the longest once and filters.
public enum TrainingLoadRange: String, CaseIterable, Sendable {
    case sevenDays, thirtyDays, sixWeeks, ninetyDays, threeMonths, oneYear, allHistory

    /// The first day of the range that ends on `today` (inclusive).
    public func start(endingOn today: Date, calendar: Calendar) -> Date {
        let end = calendar.startOfDay(for: today)
        let start =
            switch self {
            case .allHistory: Date.distantPast
            case .sevenDays: calendar.date(byAdding: .day, value: -6, to: end)
            case .thirtyDays: calendar.date(byAdding: .day, value: -29, to: end)
            case .ninetyDays: calendar.date(byAdding: .day, value: -89, to: end)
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
    /// Scheduled loads are display-only. The first projected form uses the last recorded closing state.
    public static func forecast(
        after last: TrainingLoadDay, calendar: Calendar, plannedLoads: [Date: Double] = [:],
        overrides: [Date: Double] = [:]
    )
        -> [TrainingLoadDay]
    {
        var ctl = last.ctl
        var atl = last.atl
        return (1...14).compactMap { offset in
            guard let date = calendar.date(byAdding: .day, value: offset, to: last.date) else { return nil }
            let tsb = ctl - atl
            let load = overrides[date] ?? plannedLoads[date] ?? 0
            ctl = ctl * (41.0 / 43.0) + load * (2.0 / 43.0)
            atl = atl * 0.75 + load * 0.25
            return TrainingLoadDay(date: date, load: load, ctl: ctl, atl: atl, tsb: tsb)
        }
    }

    /// Match Swift Charts calendar bins, including short and long daylight-saving days.
    public static func selected<Item>(
        _ items: [Item], at cursor: Date?, unit: Calendar.Component, calendar: Calendar, date: KeyPath<Item, Date>
    ) -> Item? {
        guard let cursor else { return items.last }
        guard let interval = calendar.dateInterval(of: unit, for: cursor) else { return nil }
        return items.first { interval.start <= $0[keyPath: date] && $0[keyPath: date] < interval.end }
    }

    /// The summed load per week, oldest first; weeks without a stored day are left out.
    public static func weekly(_ days: [TrainingLoadDay], calendar: Calendar) -> [TrainingLoadWeek] {
        var sums: [Date: Double] = [:]
        for day in days {
            guard let start = calendar.dateInterval(of: .weekOfYear, for: day.date)?.start else { continue }
            sums[start, default: 0] += day.load
        }
        return sums.map { TrainingLoadWeek(start: $0.key, load: $0.value) }.sorted { $0.start < $1.start }
    }

    /// Each method's threshold status on `scale`: TRIMP^exp needs HRmax (and uses resting HR, defaulting to 60 bpm as
    /// an estimate), hrTSS needs LTHR, rTSS needs threshold pace and sTSS needs CSS; sRPE needs only the session's RPE.
    public static func methods(
        values: [String: Double], estimated: Set<String>, scale: TrainingLoadScale = .tss
    ) -> [LoadMethodStatus] {
        let activeMethods: [LoadMethodStatus.Method] =
            scale == .tss ? [.hrtss, .rtss, .stss, .srpe] : [.trimp, .rtss, .stss, .srpe]
        return activeMethods.map { method in
            switch method {
            case .trimp:
                guard values["hrMax"] != nil else { return LoadMethodStatus(method: method, source: .missing) }
                let usesEstimate =
                    estimated.contains("hrMax") || values["hrRest"] == nil || estimated.contains("hrRest")
                return LoadMethodStatus(method: method, source: usesEstimate ? .estimated : .user)
            case .hrtss:
                guard values["lthr"] != nil else { return LoadMethodStatus(method: method, source: .missing) }
                return LoadMethodStatus(method: method, source: estimated.contains("lthr") ? .estimated : .user)
            case .rtss:
                guard values["thresholdSpeedMps"] != nil else {
                    return LoadMethodStatus(method: method, source: .missing)
                }
                return LoadMethodStatus(
                    method: method, source: estimated.contains("thresholdSpeedMps") ? .estimated : .user)
            case .stss:
                guard values["cssMps"] != nil else { return LoadMethodStatus(method: method, source: .missing) }
                return LoadMethodStatus(method: method, source: estimated.contains("cssMps") ? .estimated : .user)
            case .srpe:
                return LoadMethodStatus(method: method, source: .notNeeded)
            }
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
