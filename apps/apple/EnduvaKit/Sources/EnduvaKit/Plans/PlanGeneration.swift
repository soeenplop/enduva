import EnduvaAPIClient
import Foundation

/// The choices an AI plan is generated from (#652, `POST /v1/ai/plan-generations`).
public struct PlanChoices: Equatable, Sendable {
    public typealias Focus = Components.Schemas.PlanFocus
    public typealias Sport = Components.Schemas.PlanGenerationRequest.sportsPayloadPayload
    public typealias Experience = Components.Schemas.PlanGenerationRequest.experiencePayload

    /// The most endurance sports a plan takes.
    public static let maxSports = 3
    public static let maxWeeks = 16
    public static let hours: ClosedRange<Double> = 1...20
    /// The longest goal the API takes, in UTF-16 code units as it counts them.
    public static let maxGoalLength = 300

    public var focus: Focus
    /// The endurance sports: at least one for endurance and hybrid, none for strength.
    public var sports: [Sport]
    public var experience: Experience
    /// The first day, `yyyy-MM-dd`.
    public var startDate: String
    public var weeks: Int
    public var daysPerWeek: Int
    public var hoursPerWeek: Double
    /// The goal in the user's words; sent to the AI provider. Blank means none. Longer text is cut to the API's limit.
    public var goal: String {
        didSet {
            guard goal.utf16.count > Self.maxGoalLength else { return }
            var cut = goal
            while cut.utf16.count > Self.maxGoalLength { cut.removeLast() }
            goal = cut
        }
    }

    public init(
        focus: Focus = .endurance, sports: [Sport] = [.run], experience: Experience = .beginner, startDate: String,
        weeks: Int = 8, daysPerWeek: Int = 3, hoursPerWeek: Double = 4, goal: String = ""
    ) {
        self.focus = focus
        self.sports = sports
        self.experience = experience
        self.startDate = startDate
        self.weeks = weeks
        self.daysPerWeek = daysPerWeek
        self.hoursPerWeek = hoursPerWeek
        self.goal = goal
    }

    /// The defaults, starting on the Monday on or after `today`.
    public static func defaults(today: String) -> PlanChoices {
        let monday = PlanDays.monday(of: today)
        return PlanChoices(startDate: monday == today ? today : PlanDays.add(7, to: monday))
    }

    /// Changes the focus and keeps the sports valid: none for strength, at least one otherwise.
    public mutating func setFocus(_ focus: Focus) {
        self.focus = focus
        if focus == .strength {
            sports = []
        } else if sports.isEmpty {
            sports = [.run]
        }
    }

    /// Adds or removes a sport; adding past the limit is ignored.
    public mutating func toggle(_ sport: Sport) {
        if let index = sports.firstIndex(of: sport) {
            sports.remove(at: index)
        } else if sports.count < Self.maxSports {
            sports.append(sport)
        }
    }

    /// Whether the API takes these choices.
    public var isValid: Bool {
        (focus == .strength) == sports.isEmpty && PlanDays.date(startDate) != nil && (1...Self.maxWeeks) ~= weeks
            && (1...6) ~= daysPerWeek && Self.hours ~= hoursPerWeek && goal.utf16.count <= Self.maxGoalLength
    }

    var request: Components.Schemas.PlanGenerationRequest {
        let goal = goal.trimmingCharacters(in: .whitespacesAndNewlines)
        return .init(
            focus: focus, goal: goal.isEmpty ? nil : goal, sports: sports, experience: experience,
            startDate: startDate, weeks: weeks, daysPerWeek: daysPerWeek, hoursPerWeek: hoursPerWeek)
    }
}

/// A generated plan as the API saved it: a draft (#695) the preview shows, keeping accepts and discarding deletes.
public struct GeneratedPlan: Equatable, Sendable, Identifiable {
    public let id: UUID
    public var name: String
    public var goal: String?
    public var startDate: String
    public var endDate: String
    /// By day, then order.
    public var sessions: [PlannedSessionItem]

    public init(
        id: UUID, name: String, goal: String? = nil, startDate: String, endDate: String,
        sessions: [PlannedSessionItem]
    ) {
        self.id = id
        self.name = name
        self.goal = goal
        self.startDate = startDate
        self.endDate = endDate
        self.sessions = sessions
    }

    /// The plan's days in weeks of seven from its first day, each day with its sessions.
    public var weeks: [[(day: String, sessions: [PlannedSessionItem])]] {
        var weeks: [[(day: String, sessions: [PlannedSessionItem])]] = []
        var day = startDate
        var index = 0
        while day <= endDate, PlanDays.date(day) != nil {
            if index % 7 == 0 { weeks.append([]) }
            let current = day
            weeks[weeks.count - 1].append((current, sessions.filter { $0.day == current }))
            day = PlanDays.add(1, to: day)
            index += 1
        }
        return weeks
    }
}

/// Why generating or discarding a plan didn't work.
public enum PlanGenerationProblem: Error, Equatable, Sendable {
    /// Offline, signed out or an unexpected answer. Worth a retry.
    case unavailable
    /// Today's AI quota is used up.
    case quotaExceeded
    /// The AI training/coach consent isn't given.
    case consentRequired
    /// The health data consent isn't given.
    case healthConsentRequired
    /// AI is switched off on the server.
    case notConfigured
    /// Too many generations at once.
    case busy
    /// The model didn't produce a usable plan, also on its second try.
    case invalidOutput
}

/// Generates a plan (`POST /v1/ai/plan-generations`), reads the draft left behind (`GET /v1/plans/draft`), keeps one
/// (`POST /v1/plans/{id}/accept`) and discards one (`DELETE /v1/plans/{id}`).
public struct APIPlanGenerationSource: Sendable {
    /// The API's two model calls of up to 60 s each, its checks and a margin.
    public static let timeout: TimeInterval = 150

    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    public func generate(_ choices: PlanChoices) async throws(PlanGenerationProblem) -> GeneratedPlan {
        let response: Operations.generatePlan.Output
        do {
            response = try await client.generatePlan(body: .json(choices.request))
        } catch {
            throw .unavailable
        }
        switch response {
        case .created(let created):
            guard let body = try? created.body.json, let plan = Self.plan(body) else { throw .unavailable }
            return plan
        case .forbidden(let forbidden):
            throw Self.problem(code: try? forbidden.body.application_problem_plus_json.code)
        case .tooManyRequests(let tooMany):
            throw Self.problem(code: try? tooMany.body.application_problem_plus_json.code)
        case .serviceUnavailable(let unavailable):
            throw Self.problem(code: try? unavailable.body.application_problem_plus_json.code)
        default:
            throw .unavailable
        }
    }

    /// Deletes the plan; one already gone counts as discarded.
    public func discard(id: UUID) async throws(PlanGenerationProblem) {
        do {
            switch try await client.deletePlan(path: .init(id: id.uuidString.lowercased())) {
            case .noContent, .notFound: return
            default: throw PlanGenerationProblem.unavailable
            }
        } catch {
            throw .unavailable
        }
    }

    /// The draft waiting to be kept or discarded, if any.
    public func draft() async throws(PlanGenerationProblem) -> GeneratedPlan? {
        let response: Operations.getPlanDraft.Output
        do {
            response = try await client.getPlanDraft()
        } catch {
            throw .unavailable
        }
        guard case .ok(let ok) = response, let body = try? ok.body.json else { throw .unavailable }
        guard let plan = body.plan else { return nil }
        guard let draft = Self.plan(plan) else { throw .unavailable }
        return draft
    }

    /// Keeps the draft: it becomes an active plan.
    public func accept(id: UUID) async throws(PlanGenerationProblem) {
        let response: Operations.acceptPlan.Output
        do {
            response = try await client.acceptPlan(path: .init(id: id.uuidString.lowercased()))
        } catch {
            throw .unavailable
        }
        guard case .ok = response else { throw .unavailable }
    }

    static func plan(_ plan: Components.Schemas.TrainingPlanDetail) -> GeneratedPlan? {
        guard let id = UUID(uuidString: plan.id) else { return nil }
        return GeneratedPlan(
            id: id, name: plan.name, goal: plan.goal, startDate: plan.startDate, endDate: plan.endDate,
            sessions: plan.sessions.compactMap(APIPlanSource.item))
    }

    static func problem(code: String?) -> PlanGenerationProblem {
        switch code {
        case "ai_quota_exceeded": .quotaExceeded
        case "ai_consent_required": .consentRequired
        case "consent_required": .healthConsentRequired
        case "ai_unavailable": .notConfigured
        case "rate_limited": .busy
        case "ai_output_invalid": .invalidOutput
        default: .unavailable
        }
    }
}
