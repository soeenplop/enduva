import EnduvaAPIClient
import Foundation

/// The AI analysis of an activity as the server reports it (`GET /v1/activities/{id}/analysis`).
public enum ActivityAnalysisStatus: Equatable, Sendable {
    /// Not written yet; the user can ask for one.
    case none
    /// Queued or being written.
    case pending
    case ready(String)
    /// The last attempt failed; asking again retries.
    case failed
    /// AI is switched off on the server.
    case notConfigured
    /// The AI training/coach consent isn't given.
    case consentRequired
    /// The health-data consent isn't given, so the analysis can't be read (#594).
    case healthConsentRequired
}

/// Why reading or requesting the analysis didn't work.
public enum ActivityAnalysisProblem: Error, Equatable, Sendable {
    /// Offline, signed out, not on the server yet or an unexpected answer. Worth a retry.
    case unavailable
    /// Today's AI quota is used up.
    case quotaExceeded
    case consentRequired
    /// The health-data consent isn't given (`403 consent_required`).
    case healthConsentRequired
    case notConfigured
}

/// Reads and requests an activity's AI analysis.
public struct APIActivityAnalysisSource: Sendable {
    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    public func analysis(activityId: UUID) async throws(ActivityAnalysisProblem) -> ActivityAnalysisStatus {
        let response: Operations.getActivityAnalysis.Output
        do {
            response = try await client.getActivityAnalysis(path: .init(id: Self.id(activityId)))
        } catch {
            throw .unavailable
        }
        switch response {
        case .ok(let ok):
            guard let body = try? ok.body.json else { throw .unavailable }
            return Self.status(body)
        case .forbidden(let forbidden):
            throw Self.problem(code: try? forbidden.body.application_problem_plus_json.code)
        default:
            throw .unavailable
        }
    }

    /// Queues a new analysis; the answer is the pending one (or the one already pending).
    public func regenerate(activityId: UUID) async throws(ActivityAnalysisProblem) -> ActivityAnalysisStatus {
        let response: Operations.regenerateActivityAnalysis.Output
        do {
            response = try await client.regenerateActivityAnalysis(path: .init(id: Self.id(activityId)))
        } catch {
            throw .unavailable
        }
        switch response {
        case .accepted(let accepted):
            guard let body = try? accepted.body.json else { throw .unavailable }
            return Self.status(body)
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

    static func status(_ analysis: Components.Schemas.ActivityAnalysis) -> ActivityAnalysisStatus {
        switch analysis.status {
        case .none: .none
        case .pending: .pending
        case .ready: analysis.text.map(ActivityAnalysisStatus.ready) ?? .failed
        case .failed: .failed
        case .unavailable: analysis.reason == .ai_consent_required ? .consentRequired : .notConfigured
        }
    }

    /// The problem codes the endpoints answer with; any other (e.g. `rate_limited`) is worth a retry.
    static func problem(code: String?) -> ActivityAnalysisProblem {
        switch code {
        case "ai_quota_exceeded": .quotaExceeded
        case "ai_consent_required": .consentRequired
        case "consent_required": .healthConsentRequired
        case "ai_unavailable": .notConfigured
        default: .unavailable
        }
    }

    private static func id(_ activityId: UUID) -> String { activityId.uuidString.lowercased() }
}
