import EnduvaAPIClient
import Foundation

/// Reads and requests a finished strength workout's AI analysis (`GET /v1/workouts/{id}/analysis`, #520). The answer
/// has the activity analysis's shape and error codes, so it maps onto `ActivityAnalysisStatus` and
/// `ActivityAnalysisProblem` and drives the same `ActivityAnalysisModel`.
public struct APIWorkoutAnalysisSource: Sendable {
    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    /// The analysis; a workout the server doesn't know yet (not synced) is `unavailable`, worth a retry later.
    public func analysis(workoutId: UUID) async throws(ActivityAnalysisProblem) -> ActivityAnalysisStatus {
        let response: Operations.getWorkoutAnalysis.Output
        do {
            response = try await client.getWorkoutAnalysis(path: .init(id: Self.id(workoutId)))
        } catch {
            throw .unavailable
        }
        switch response {
        case .ok(let ok):
            guard let body = try? ok.body.json else { throw .unavailable }
            return APIActivityAnalysisSource.status(body)
        case .forbidden(let forbidden):
            throw APIActivityAnalysisSource.problem(code: try? forbidden.body.application_problem_plus_json.code)
        default:
            throw .unavailable
        }
    }

    /// Queues a new analysis; the answer is the pending one (or the one already pending).
    public func regenerate(workoutId: UUID) async throws(ActivityAnalysisProblem) -> ActivityAnalysisStatus {
        let response: Operations.regenerateWorkoutAnalysis.Output
        do {
            response = try await client.regenerateWorkoutAnalysis(path: .init(id: Self.id(workoutId)))
        } catch {
            throw .unavailable
        }
        switch response {
        case .accepted(let accepted):
            guard let body = try? accepted.body.json else { throw .unavailable }
            return APIActivityAnalysisSource.status(body)
        case .forbidden(let forbidden):
            throw APIActivityAnalysisSource.problem(code: try? forbidden.body.application_problem_plus_json.code)
        case .tooManyRequests(let tooMany):
            throw APIActivityAnalysisSource.problem(code: try? tooMany.body.application_problem_plus_json.code)
        case .serviceUnavailable(let unavailable):
            throw APIActivityAnalysisSource.problem(code: try? unavailable.body.application_problem_plus_json.code)
        default:
            throw .unavailable
        }
    }

    private static func id(_ workoutId: UUID) -> String { workoutId.uuidString.lowercased() }
}
