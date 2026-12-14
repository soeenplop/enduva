import EnduvaAPIClient
import Foundation

// The plan and activity cards of the coach chat (#86 phase 3, ADR-0011).

/// A planned session on a card, as the change left it.
public struct CoachPlanSession: Equatable, Sendable, Identifiable {
    public enum Change: Equatable, Sendable {
        case added
        case changed
        /// No longer in the plan.
        case removed
    }

    /// The session as the plan calendar shows it; `originalDay` is the day this change moved it from.
    public var session: PlannedSessionItem
    /// The heart rate zone to stay in, 1–5.
    public var zone: Int?
    public var change: Change

    public var id: UUID { session.id }

    public init(session: PlannedSessionItem, zone: Int? = nil, change: Change = .added) {
        self.session = session
        self.zone = zone
        self.change = change
    }
}

/// A training plan the coach created, changed or removed.
public struct CoachPlanCard: Equatable, Sendable {
    public struct Week: Equatable, Sendable {
        /// Its Monday, `YYYY-MM-DD`.
        public var startDate: String
        /// Training sessions, without rest days.
        public var sessions: Int
        public var durationS: Double

        public init(startDate: String, sessions: Int, durationS: Double) {
            self.startDate = startDate
            self.sessions = sessions
            self.durationS = durationS
        }
    }

    public var planId: UUID
    public var name: String
    /// `active`, `completed` or `archived`.
    public var status: String
    public var startDate: String
    public var endDate: String
    /// Training sessions, without rest days.
    public var sessionCount: Int
    public var weeks: [Week]
    /// The sessions of a short plan; empty for a longer one, which shows its weeks.
    public var sessions: [CoachPlanSession]

    public init(
        planId: UUID, name: String, status: String = "active", startDate: String, endDate: String, sessionCount: Int,
        weeks: [Week], sessions: [CoachPlanSession] = []
    ) {
        self.planId = planId
        self.name = name
        self.status = status
        self.startDate = startDate
        self.endDate = endDate
        self.sessionCount = sessionCount
        self.weeks = weeks
        self.sessions = sessions
    }
}

/// Sessions of a plan the coach added, changed or removed, by day.
public struct CoachSessionsCard: Equatable, Sendable {
    public var planId: UUID
    public var planName: String
    public var sessions: [CoachPlanSession]

    public init(planId: UUID, planName: String, sessions: [CoachPlanSession]) {
        self.planId = planId
        self.planName = planName
        self.sessions = sessions
    }

    /// The day the calendar opens on: the first session still in the plan, else the first one.
    public var firstDay: String? {
        (sessions.first { $0.change != .removed } ?? sessions.first)?.session.day
    }
}

/// An endurance activity the coach logged, changed or removed.
public struct CoachActivityCard: Equatable, Sendable {
    public var activityId: UUID
    public var title: String?
    /// The local day it started, `YYYY-MM-DD`.
    public var date: String
    /// Nil for a sport this build doesn't know.
    public var sport: ActivitySport?
    public var durationS: Double
    public var distanceM: Double?
    public var speedMps: Double?
    public var rpe: Double?

    public init(
        activityId: UUID, title: String? = nil, date: String, sport: ActivitySport?, durationS: Double,
        distanceM: Double? = nil, speedMps: Double? = nil, rpe: Double? = nil
    ) {
        self.activityId = activityId
        self.title = title
        self.date = date
        self.sport = sport
        self.durationS = durationS
        self.distanceM = distanceM
        self.speedMps = speedMps
        self.rpe = rpe
    }
}

extension APICoachSource {
    /// The content of a plan, sessions or activity card; nil for a kind this build doesn't know.
    static func enduranceContent(_ card: Components.Schemas.CoachCard) -> CoachCard.Content? {
        switch card.kind {
        case "plan": card.plan.flatMap(Self.plan).map { .plan($0) }
        case "sessions": card.sessions.flatMap(Self.sessions).map { .sessions($0) }
        case "activity": card.activity.flatMap(Self.activity).map { .activity($0) }
        default: nil
        }
    }

    static func plan(_ plan: Components.Schemas.CoachPlanCard) -> CoachPlanCard? {
        guard let id = UUID(uuidString: plan.planId) else { return nil }
        return CoachPlanCard(
            planId: id, name: plan.name, status: plan.status, startDate: plan.startDate, endDate: plan.endDate,
            sessionCount: plan.sessionCount,
            weeks: plan.weeks.map { .init(startDate: $0.startDate, sessions: $0.sessions, durationS: $0.durationS) },
            sessions: plan.sessions.compactMap(Self.planSession))
    }

    static func sessions(_ card: Components.Schemas.CoachSessionsCard) -> CoachSessionsCard? {
        guard let id = UUID(uuidString: card.planId) else { return nil }
        return CoachSessionsCard(
            planId: id, planName: card.planName, sessions: card.sessions.compactMap(Self.planSession))
    }

    static func activity(_ activity: Components.Schemas.CoachActivityCard) -> CoachActivityCard? {
        guard let id = UUID(uuidString: activity.activityId) else { return nil }
        return CoachActivityCard(
            activityId: id, title: activity.title, date: activity.date,
            sport: ActivitySport(rawValue: activity.sport), durationS: activity.durationS,
            distanceM: activity.distanceM, speedMps: activity.speedMps, rpe: activity.rpe)
    }

    private static func planSession(_ session: Components.Schemas.CoachPlanSession) -> CoachPlanSession? {
        guard let id = UUID(uuidString: session.sessionId) else { return nil }
        let change: CoachPlanSession.Change =
            switch session.change {
            case "added": .added
            case "removed": .removed
            default: .changed
            }
        return CoachPlanSession(
            session: PlannedSessionItem(
                id: id, day: session.date, originalDay: session.movedFrom,
                kind: APIPlanSource.kind(session.kind, sport: session.sport), title: session.title,
                durationS: session.durationS, distanceM: session.distanceM,
                status: APIPlanSource.status(session.status)),
            zone: session.zone.map { Int($0) }, change: change)
    }
}
