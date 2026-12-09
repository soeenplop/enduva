import EnduvaAPIClient
import Foundation

/// The structured text of a ready overall analysis. Plain text, not medical advice.
public struct OverallAnalysisOutput: Equatable, Sendable {
    /// The current state and the trends of the last weeks.
    public var assessment: String
    /// Up to 4 risks; empty if there are none.
    public var risks: [String]
    /// What to focus on in the next 1–2 weeks.
    public var focus: String
    public var training: [String]
    /// Empty without nutrition data.
    public var nutrition: [String]

    public init(assessment: String, risks: [String], focus: String, training: [String], nutrition: [String]) {
        self.assessment = assessment
        self.risks = risks
        self.focus = focus
        self.training = training
        self.nutrition = nutrition
    }
}

/// One version of the overall AI analysis. The history list carries no `output`; a single version read by id does
/// once it is ready.
public struct OverallAnalysisVersion: Equatable, Sendable, Identifiable {
    public enum Status: Equatable, Sendable {
        case pending
        case ready
        case failed
    }

    public let id: UUID
    public var status: Status
    public var output: OverallAnalysisOutput?
    public var requestedAt: Date

    public init(id: UUID, status: Status, output: OverallAnalysisOutput? = nil, requestedAt: Date) {
        self.id = id
        self.status = status
        self.output = output
        self.requestedAt = requestedAt
    }
}

/// Whether a new version can be generated.
public enum OverallAnalysisAvailability: Equatable, Sendable {
    case available
    /// AI is switched off on the server.
    case notConfigured
    /// The AI training/coach consent isn't given.
    case consentRequired
}

/// The versions, newest first, and whether a new one can be generated.
public struct OverallAnalysisHistory: Equatable, Sendable {
    public var availability: OverallAnalysisAvailability
    public var versions: [OverallAnalysisVersion]

    public init(availability: OverallAnalysisAvailability, versions: [OverallAnalysisVersion]) {
        self.availability = availability
        self.versions = versions
    }
}

/// Why reading or generating the overall analysis didn't work.
public enum OverallAnalysisProblem: Error, Equatable, Sendable {
    /// Offline, signed out or an unexpected answer. Worth a retry.
    case unavailable
    /// The requested version no longer exists (for example replaced after another device generated a new one).
    case notFound
    /// Today's AI quota is used up.
    case quotaExceeded
    /// The AI training/coach consent isn't given.
    case consentRequired
    /// The health data consent isn't given; nothing can be read.
    case healthConsentRequired
    /// AI is switched off on the server.
    case notConfigured
}

/// Lists, reads and generates versions of the overall AI analysis (`/v1/ai/overall-analyses`).
public struct APIOverallAnalysisSource: Sendable {
    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    public func history() async throws(OverallAnalysisProblem) -> OverallAnalysisHistory {
        let response: Operations.listOverallAnalyses.Output
        do {
            response = try await client.listOverallAnalyses()
        } catch {
            throw .unavailable
        }
        switch response {
        case .ok(let ok):
            guard let body = try? ok.body.json else { throw .unavailable }
            return try Self.history(body)
        case .forbidden(let forbidden):
            throw Self.problem(code: try? forbidden.body.application_problem_plus_json.code)
        default:
            throw .unavailable
        }
    }

    public func version(id: UUID) async throws(OverallAnalysisProblem) -> OverallAnalysisVersion {
        let response: Operations.getOverallAnalysis.Output
        do {
            response = try await client.getOverallAnalysis(path: .init(id: id.uuidString.lowercased()))
        } catch {
            throw .unavailable
        }
        switch response {
        case .ok(let ok):
            guard let body = try? ok.body.json else { throw .unavailable }
            return try Self.version(body)
        case .notFound:
            throw .notFound
        case .forbidden(let forbidden):
            throw Self.problem(code: try? forbidden.body.application_problem_plus_json.code)
        default:
            throw .unavailable
        }
    }

    /// Queues a new version; the answer is the pending one (or the one already pending).
    public func generate() async throws(OverallAnalysisProblem) -> OverallAnalysisVersion {
        let response: Operations.generateOverallAnalysis.Output
        do {
            response = try await client.generateOverallAnalysis()
        } catch {
            throw .unavailable
        }
        switch response {
        case .accepted(let accepted):
            guard let body = try? accepted.body.json else { throw .unavailable }
            return try Self.version(body)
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

    static func history(_ list: Components.Schemas.OverallAnalysisList) throws(OverallAnalysisProblem)
        -> OverallAnalysisHistory
    {
        let availability: OverallAnalysisAvailability =
            switch list.availability {
            case .available: .available
            case .not_configured: .notConfigured
            case .ai_consent_required: .consentRequired
            }
        var versions: [OverallAnalysisVersion] = []
        for item in list.versions {
            versions.append(try Self.version(item))
        }
        return OverallAnalysisHistory(availability: availability, versions: versions)
    }

    /// A ready version whose output is missing (as in the list) stays `ready`; the view reads it by id for the text.
    static func version(_ analysis: Components.Schemas.OverallAnalysis) throws(OverallAnalysisProblem)
        -> OverallAnalysisVersion
    {
        guard let id = UUID(uuidString: analysis.id) else { throw .unavailable }
        let status: OverallAnalysisVersion.Status =
            switch analysis.status {
            case .pending: .pending
            case .ready: .ready
            case .failed: .failed
            }
        let output = analysis.output.map {
            OverallAnalysisOutput(
                assessment: $0.assessment, risks: $0.risks, focus: $0.focus, training: $0.training,
                nutrition: $0.nutrition)
        }
        return OverallAnalysisVersion(id: id, status: status, output: output, requestedAt: analysis.requestedAt)
    }

    /// The problem codes the endpoints answer with; any other (e.g. `rate_limited`) is worth a retry.
    static func problem(code: String?) -> OverallAnalysisProblem {
        switch code {
        case "ai_quota_exceeded": .quotaExceeded
        case "ai_consent_required": .consentRequired
        case "consent_required": .healthConsentRequired
        case "ai_unavailable": .notConfigured
        default: .unavailable
        }
    }
}
