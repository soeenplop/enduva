import EnduvaAPIClient
import Foundation

/// A planned session of the plan calendar (task 4.3, ADR-0009), on its local day (`yyyy-MM-dd`).
public struct PlannedSessionItem: Equatable, Sendable, Identifiable {
    public enum Kind: Equatable, Sendable {
        /// An endurance session; nil for a sport this build doesn't know.
        case endurance(ActivitySport?)
        case strength
        case rest
        /// A kind this build doesn't know.
        case other
    }

    public enum Status: Equatable, Sendable {
        case planned
        /// Moved to `day` and still to do; `originalDay` is the day before the first move.
        case moved
        case done
        case skipped
        /// A status this build doesn't know; shown without actions.
        case other
    }

    public let id: UUID
    public var day: String
    public var originalDay: String?
    public var sortOrder: Int
    public var kind: Kind
    public var title: String?
    public var durationS: Double?
    public var distanceM: Double?
    public var status: Status

    public init(
        id: UUID, day: String, originalDay: String? = nil, sortOrder: Int = 0, kind: Kind, title: String? = nil,
        durationS: Double? = nil, distanceM: Double? = nil, status: Status = .planned
    ) {
        self.id = id
        self.day = day
        self.originalDay = originalDay
        self.sortOrder = sortOrder
        self.kind = kind
        self.title = title
        self.durationS = durationS
        self.distanceM = distanceM
        self.status = status
    }

    /// Still to do: it can be moved or skipped.
    public var isOpen: Bool { status == .planned || status == .moved }
}

/// The weekly adaptation that eased (part of) a week of the calendar (task 4.5): why, and how much.
public struct PlanWeekAdaptation: Equatable, Sendable, Identifiable {
    public enum Reason: Equatable, Sendable {
        /// Most of last week was missed: an easy re-entry week.
        case missedWeek
        /// Part of last week was missed: less volume.
        case lowCompletion
        /// Last week's sessions felt very hard.
        case highRPE
        /// Form (TSB) far below zero.
        case highFatigue
    }

    public let id: UUID
    /// Known reasons only; an unknown one is left out.
    public var reasons: [Reason]
    /// The model's short explanation in the user's language, if any.
    public var summary: String?
    /// The share of the planned volume kept.
    public var volumePercent: Int
    /// The highest heart-rate zone of the week; nil for no cap.
    public var maxZone: Int?
    /// How many sessions were eased.
    public var changedSessions: Int

    public init(
        id: UUID, reasons: [Reason], summary: String? = nil, volumePercent: Int, maxZone: Int? = nil,
        changedSessions: Int = 0
    ) {
        self.id = id
        self.reasons = reasons
        self.summary = summary
        self.volumePercent = volumePercent
        self.maxZone = maxZone
        self.changedSessions = changedSessions
    }
}

/// One week of the calendar.
public struct PlanWeek: Equatable, Sendable {
    /// Whether the user has an active plan at all (the empty state differs from an empty week).
    public var hasPlan: Bool
    /// By day, then order.
    public var sessions: [PlannedSessionItem]
    /// Adaptations of the active plans that eased this week.
    public var adaptations: [PlanWeekAdaptation]

    public init(hasPlan: Bool, sessions: [PlannedSessionItem], adaptations: [PlanWeekAdaptation] = []) {
        self.hasPlan = hasPlan
        self.sessions = sessions
        self.adaptations = adaptations
    }
}

/// An edit the calendar offers.
public enum PlanSessionChange: Equatable, Sendable {
    case move(to: String)
    case skip
    /// Plans a skipped session again (`moved` if it was moved before).
    case unskip
}

/// Reading or changing the plan didn't work: offline, signed out, the session is gone or already done.
public struct PlanUnavailable: Error, Equatable, Sendable {
    public init() {}
}

/// Day arithmetic on `yyyy-MM-dd` days, in a fixed Gregorian UTC calendar so no time zone shifts a day.
public enum PlanDays {
    static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC") ?? .gmt
        return calendar
    }()

    /// The day as a date at midnight UTC; nil if it isn't a real day.
    public static func date(_ day: String) -> Date? {
        guard let date = TrainingLoadShaping.day(day, calendar: calendar),
            TrainingLoadShaping.apiDay(date, calendar: calendar) == day
        else { return nil }
        return date
    }

    /// The day of a date at midnight UTC (as `date(_:)` and a UTC date picker give).
    public static func day(_ date: Date) -> String {
        TrainingLoadShaping.apiDay(date, calendar: calendar)
    }

    /// `date`'s local day in the time zone of `calendar` (the user's), e.g. today. The day is always Gregorian, whatever
    /// calendar the device uses (a Buddhist calendar would give the year 2569 for 2026).
    public static func localDay(_ date: Date, calendar: Calendar) -> String {
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.timeZone = calendar.timeZone
        return TrainingLoadShaping.apiDay(date, calendar: gregorian)
    }

    /// `day` plus `days` (negative goes back).
    public static func add(_ days: Int, to day: String) -> String {
        guard let date = date(day), let moved = calendar.date(byAdding: .day, value: days, to: date) else { return day }
        return self.day(moved)
    }

    /// Calendar pagination follows the account preference. The API uses the same ISO weekday for weekly summaries.
    public static func start(of day: String, weekStart: Int) -> String {
        guard let date = date(day) else { return day }
        let isoDay = (calendar.component(.weekday, from: date) + 5) % 7 + 1
        return add(-((isoDay - weekStart + 7) % 7), to: day)
    }

    public static func monday(of day: String) -> String {
        guard let date = date(day) else { return day }
        let weekday = calendar.component(.weekday, from: date)  // 1 = Sunday
        return add(-((weekday + 5) % 7), to: day)
    }

    /// The seven days from `monday`.
    public static func week(from monday: String) -> [String] {
        (0..<7).map { add($0, to: monday) }
    }
}

/// The calendar's REST calls: `GET /v1/plans`, `GET /v1/planned-sessions` and `PATCH /v1/planned-sessions/{id}`, and
/// `GET /v1/plans/{id}` of the active plans for their latest adaptation (task 4.5; sent only with the health-data
/// consent). Plans hold no health data: no consent needed.
public struct APIPlanSource: Sendable {
    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    /// The sessions of the active plans from `from` to `to` (inclusive), and whether there is an active plan.
    public func week(from: String, to: String) async throws(PlanUnavailable) -> PlanWeek {
        do {
            async let plans = client.listPlans()
            async let sessions = client.listPlannedSessions(query: .init(from: from, to: to))
            guard case .ok(let plansResponse) = try await plans, case .ok(let sessionsResponse) = try await sessions
            else { throw PlanUnavailable() }
            let planList = try plansResponse.body.json
            var details: [Components.Schemas.TrainingPlanDetail] = []
            for plan in planList.items where plan.status == "active" {
                guard case .ok(let response) = try await client.getPlan(path: .init(id: plan.id))
                else { throw PlanUnavailable() }
                details.append(try response.body.json)
            }
            return Self.week(plans: planList, sessions: try sessionsResponse.body.json, details: details, from: from)
        } catch {
            throw PlanUnavailable()
        }
    }

    /// The sessions of the active plans from `from` to `to` (inclusive), as the API has them (for the Watch schedule).
    public func sessions(from: String, to: String) async throws(PlanUnavailable) -> [Components.Schemas.PlannedSession]
    {
        do {
            guard case .ok(let response) = try await client.listPlannedSessions(query: .init(from: from, to: to))
            else { throw PlanUnavailable() }
            return try response.body.json.items
        } catch {
            throw PlanUnavailable()
        }
    }

    /// Applies `change` and returns the session as it is now.
    public func update(id: UUID, _ change: PlanSessionChange) async throws(PlanUnavailable) -> PlannedSessionItem {
        let body: Components.Schemas.PlannedSessionUpdate
        switch change {
        case .move(let day): body = .init(date: day)
        case .skip: body = .init(status: .skipped)
        case .unskip: body = .init(status: .planned)
        }
        do {
            guard
                case .ok(let response) = try await client.updatePlannedSession(
                    path: .init(id: id.uuidString.lowercased()), body: .json(body)),
                let item = Self.item(try response.body.json)
            else { throw PlanUnavailable() }
            return item
        } catch {
            throw PlanUnavailable()
        }
    }

    static func week(
        plans: Components.Schemas.TrainingPlanList, sessions: Components.Schemas.PlannedSessionList,
        details: [Components.Schemas.TrainingPlanDetail] = [], from: String = ""
    ) -> PlanWeek {
        PlanWeek(
            hasPlan: plans.items.contains { $0.status == "active" },
            sessions: sessions.items.compactMap(item).sorted { ($0.day, $0.sortOrder) < ($1.day, $1.sortOrder) },
            adaptations: details.compactMap { $0.adaptation.flatMap { adaptation($0, from: from) } })
    }

    /// An applied adaptation whose plan week overlaps the seven days from `from`; nil otherwise.
    static func adaptation(_ adaptation: Components.Schemas.PlanAdaptation, from: String) -> PlanWeekAdaptation? {
        guard adaptation.status == "applied", let id = UUID(uuidString: adaptation.id),
            let start = PlanDays.date(adaptation.weekStart), let first = PlanDays.date(from),
            abs(start.timeIntervalSince(first)) < 7 * 86_400
        else { return nil }
        return PlanWeekAdaptation(
            id: id,
            reasons: adaptation.reasons.compactMap { reason in
                switch reason {
                case "missed_week": .missedWeek
                case "low_completion": .lowCompletion
                case "high_rpe": .highRPE
                case "high_fatigue": .highFatigue
                default: nil
                }
            },
            summary: adaptation.summary, volumePercent: adaptation.volumePercent ?? 100, maxZone: adaptation.maxZone,
            changedSessions: adaptation.changes.count)
    }

    static func item(_ session: Components.Schemas.PlannedSession) -> PlannedSessionItem? {
        guard let id = UUID(uuidString: session.id) else { return nil }
        return PlannedSessionItem(
            id: id, day: session.date, originalDay: session.originalDate, sortOrder: session.sortOrder,
            kind: kind(session.kind, sport: session.sport), title: session.title, durationS: session.targets.durationS,
            distanceM: session.targets.distanceM, status: status(session.status))
    }

    static func kind(_ kind: String, sport: String?) -> PlannedSessionItem.Kind {
        switch kind {
        case "endurance": .endurance(sport.flatMap(ActivitySport.init(rawValue:)))
        case "strength": .strength
        case "rest": .rest
        default: .other
        }
    }

    static func status(_ status: String) -> PlannedSessionItem.Status {
        switch status {
        case "planned": .planned
        case "moved": .moved
        case "done": .done
        case "skipped": .skipped
        default: .other
        }
    }
}
