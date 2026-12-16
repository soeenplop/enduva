import Foundation

/// The Today tab's figures (#674), from the training load and the plan week the other screens already read: form and
/// fitness, the week's training days and planned-session goal, and today's sessions. Days are local `yyyy-MM-dd` days.
public enum TodayOverview {
    /// How the form (TSB) reads on the active load model's bands (`+5 / −10` TSS, `+8.75 / −17.5` TRIMP^exp).
    public enum FormState: Equatable, Sendable {
        case fresh, balanced, fatigued

        public init(tsb: Double, bands: TrainingLoadFormBands = TrainingLoadScale.tss.defaultBands) {
            self = tsb > bands.fresh ? .fresh : tsb < bands.fatigued ? .fatigued : .balanced
        }
    }

    public struct Form: Equatable, Sendable {
        /// Form going into today (TSB).
        public var tsb: Double
        /// Fitness (CTL).
        public var ctl: Double
        /// The CTL change since the day before the week started; nil without a day before it.
        public var ctlChange: Double?
        public var scale: TrainingLoadScale
        public var bands: TrainingLoadFormBands
        public var state: FormState { FormState(tsb: tsb, bands: bands) }

        public init(
            tsb: Double, ctl: Double, ctlChange: Double?,
            scale: TrainingLoadScale = .trimp, bands: TrainingLoadFormBands? = nil
        ) {
            self.tsb = tsb
            self.ctl = ctl
            self.ctlChange = ctlChange
            self.scale = scale
            self.bands = bands ?? scale.defaultBands
        }
    }

    public struct MomentumDay: Equatable, Sendable, Identifiable {
        public var day: String
        /// Some training load on that day.
        public var trained: Bool
        public var isToday: Bool
        public var isFuture: Bool
        public var id: String { day }
    }

    public struct Goal: Equatable, Sendable {
        public var done: Int
        public var planned: Int
    }

    /// Today's form: the latest stored day on or before `today`; nil without any training load yet.
    public static func form(_ snapshot: TrainingLoadSnapshot, monday: String, today: String, calendar: Calendar)
        -> Form?
    {
        guard !snapshot.isEmpty else { return nil }
        let days = snapshot.days.map { (day: PlanDays.localDay($0.date, calendar: calendar), value: $0) }
        guard let latest = days.last(where: { $0.day <= today })?.value else { return nil }
        let before = days.last(where: { $0.day < monday })?.value
        return Form(
            tsb: latest.tsb, ctl: latest.ctl, ctlChange: before.map { latest.ctl - $0.ctl },
            scale: snapshot.scale, bands: snapshot.formBands)
    }

    /// The seven days from `monday`, each with whether it had training load.
    public static func momentum(_ snapshot: TrainingLoadSnapshot, monday: String, today: String, calendar: Calendar)
        -> [MomentumDay]
    {
        let trained = Set(snapshot.days.filter { $0.load > 0 }.map { PlanDays.localDay($0.date, calendar: calendar) })
        return PlanDays.week(from: monday).map { day in
            MomentumDay(day: day, trained: trained.contains(day), isToday: day == today, isFuture: day > today)
        }
    }

    /// Done of planned endurance and strength sessions in the week; nil without an active plan.
    public static func goal(_ week: PlanWeek) -> Goal? {
        guard week.hasPlan else { return nil }
        let training = week.sessions.filter(\.isTraining)
        return Goal(done: training.count { $0.status == .done }, planned: training.count)
    }

    /// How long Today keeps a loaded training load before it reads it again on appearing (#680); pull to refresh
    /// always reads it.
    public static let trainingLoadMaxAge: TimeInterval = 15 * 60

    /// Whether the training load loaded at `loadedAt` (nil: never) is due for a reload at `now`: never loaded, older
    /// than `maxAge`, or loaded "in the future" after a clock change.
    public static func needsReload(loadedAt: Date?, now: Date, maxAge: TimeInterval = trainingLoadMaxAge) -> Bool {
        guard let loadedAt else { return true }
        let age = now.timeIntervalSince(loadedAt)
        return age < 0 || age >= maxAge
    }

    /// Today's endurance and strength sessions, in their order; rest days are left out.
    public static func sessions(_ week: PlanWeek, today: String) -> (
        endurance: [PlannedSessionItem], strength: [PlannedSessionItem]
    ) {
        let ofToday = week.sessions.filter { $0.day == today }.sorted { $0.sortOrder < $1.sortOrder }
        return (
            ofToday.filter { if case .endurance = $0.kind { true } else { false } },
            ofToday.filter { $0.kind == .strength }
        )
    }
}

extension PlannedSessionItem {
    /// An endurance or strength session, not a rest day.
    fileprivate var isTraining: Bool {
        switch kind {
        case .endurance, .strength: true
        case .rest, .other: false
        }
    }
}
