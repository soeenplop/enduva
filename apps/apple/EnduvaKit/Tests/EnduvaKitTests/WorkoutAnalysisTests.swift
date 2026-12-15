import Foundation
import Testing

@testable import EnduvaKit

/// A strength workout's AI analysis (#520): the workout endpoints, mapped onto the activity analysis's states.
@MainActor @Suite(.timeLimit(.minutes(1))) struct WorkoutAnalysisTests {
    let server = APIStub.server()
    let workoutId = UUID()
    var source: APIWorkoutAnalysisSource { APIWorkoutAnalysisSource(client: server.config.api.client { "access" }) }
    var path: String { "/v1/workouts/\(workoutId.uuidString.lowercased())/analysis" }

    private func problem(_ status: Int, _ code: String) -> (status: Int, body: String) {
        (status, #"{"type":"about:blank","title":"x","status":\#(status),"code":"\#(code)"}"#)
    }

    @Test func readsTheWorkoutsAnalysis() async throws {
        server.answer = (200, #"{"status":"ready","text":"Solid bench volume.","locale":"en"}"#)
        #expect(try await source.analysis(workoutId: workoutId) == .ready("Solid bench volume."))
        #expect(server.request?.method == "GET")
        #expect(server.request?.path == path)
        #expect(server.authorization == "Bearer access")

        server.answer = (200, #"{"status":"unavailable","reason":"ai_consent_required"}"#)
        #expect(try await source.analysis(workoutId: workoutId) == .consentRequired)
    }

    @Test func anUnknownWorkoutIsWorthARetry() async {
        server.answer = problem(404, "not_found")
        await #expect(throws: ActivityAnalysisProblem.unavailable) { try await source.analysis(workoutId: workoutId) }
    }

    @Test func aWithdrawnHealthConsentSaysSoInsteadOfARetry() async {
        server.answer = problem(403, "consent_required")
        await #expect(throws: ActivityAnalysisProblem.healthConsentRequired) {
            try await source.analysis(workoutId: workoutId)
        }
    }

    @Test func regeneratesAndMapsItsProblems() async throws {
        server.answer = (202, #"{"status":"pending"}"#)
        #expect(try await source.regenerate(workoutId: workoutId) == .pending)
        #expect(server.request?.method == "POST")
        #expect(server.request?.path == "\(path)/regenerate")

        let cases: [((status: Int, body: String), ActivityAnalysisProblem)] = [
            (problem(429, "ai_quota_exceeded"), .quotaExceeded),
            (problem(429, "rate_limited"), .unavailable),
            (problem(403, "ai_consent_required"), .consentRequired),
            (problem(503, "ai_unavailable"), .notConfigured),
            (problem(404, "not_found"), .unavailable),
        ]
        for (answer, expected) in cases {
            server.answer = answer
            await #expect(throws: expected) { try await source.regenerate(workoutId: workoutId) }
        }
    }

    @Test func theModelPollsAPendingWorkoutAnalysisUntilItIsReady() async {
        server.answer = (202, #"{"status":"pending"}"#)
        server.answers = ["GET": (200, #"{"status":"none"}"#)]
        let source = source
        let id = workoutId
        let model = ActivityAnalysisModel(
            pollInterval: .milliseconds(10),
            fetch: { try await source.analysis(workoutId: id) },
            regenerate: { try await source.regenerate(workoutId: id) })
        let run = Task { await model.run() }
        while model.state != .loaded(.none) { await Task.yield() }

        await model.regenerate()
        #expect(model.state == .loaded(.pending))
        server.answers = ["GET": (200, #"{"status":"ready","text":"Done."}"#)]
        while model.state != .loaded(.ready("Done.")) { try? await Task.sleep(for: .milliseconds(5)) }
        run.cancel()
        await run.value
    }

    @Test func aQuotaErrorKeepsTheWorkoutAnalysisAndSaysSo() async {
        server.answers = [
            "GET": (200, #"{"status":"ready","text":"Old."}"#), "POST": problem(429, "ai_quota_exceeded"),
        ]
        let source = source
        let id = workoutId
        let model = ActivityAnalysisModel(
            fetch: { try await source.analysis(workoutId: id) },
            regenerate: { try await source.regenerate(workoutId: id) })
        await model.load()
        await model.regenerate()
        #expect(model.state == .loaded(.ready("Old.")))
        #expect(model.notice == .quotaExceeded)
    }
}
