import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

@Suite struct ActivityAnalysisSourceTests {
    @Test func mapsTheServerStatus() {
        let map = {
            APIActivityAnalysisSource.status(Components.Schemas.ActivityAnalysis(status: $0, reason: $1, text: $2))
        }
        #expect(map(.none, nil, nil) == .none)
        #expect(map(.pending, nil, nil) == .pending)
        #expect(map(.ready, nil, "Good run.") == .ready("Good run."))
        #expect(map(.ready, nil, nil) == .failed)
        #expect(map(.failed, nil, nil) == .failed)
        #expect(map(.unavailable, .not_configured, nil) == .notConfigured)
        #expect(map(.unavailable, .ai_consent_required, nil) == .consentRequired)
    }

    @Test func mapsTheRegenerateProblems() {
        #expect(APIActivityAnalysisSource.problem(code: "ai_quota_exceeded") == .quotaExceeded)
        #expect(APIActivityAnalysisSource.problem(code: "ai_consent_required") == .consentRequired)
        #expect(APIActivityAnalysisSource.problem(code: "consent_required") == .healthConsentRequired)
        #expect(APIActivityAnalysisSource.problem(code: "ai_unavailable") == .notConfigured)
        #expect(APIActivityAnalysisSource.problem(code: "rate_limited") == .unavailable)
        #expect(APIActivityAnalysisSource.problem(code: nil) == .unavailable)
    }
}

@MainActor @Suite struct ActivityAnalysisModelTests {
    @Test func loadsThenRegenerates() async {
        let model = ActivityAnalysisModel(fetch: { .ready("Good run.") }, regenerate: { .pending })
        await model.load()
        #expect(model.state == .loaded(.ready("Good run.")))
        await model.regenerate()
        #expect(model.state == .loaded(.pending))
    }

    @Test func aQuotaErrorKeepsTheAnalysisAndSaysSo() async {
        let model = ActivityAnalysisModel(
            fetch: { .ready("Good run.") }, regenerate: { throw ActivityAnalysisProblem.quotaExceeded })
        await model.load()
        await model.regenerate()
        #expect(model.state == .loaded(.ready("Good run.")))
        #expect(model.notice == .quotaExceeded)
        await model.load()
        #expect(model.notice == nil)
    }

    @Test func consentAndConfigurationProblemsShowTheirHint() async {
        let model = ActivityAnalysisModel(
            fetch: { .none }, regenerate: { throw ActivityAnalysisProblem.consentRequired })
        await model.load()
        await model.regenerate()
        #expect(model.state == .loaded(.consentRequired))
    }

    @Test func aWithdrawnHealthConsentShowsItsHintInsteadOfTheRetry() async {
        let model = ActivityAnalysisModel(
            fetch: { throw ActivityAnalysisProblem.healthConsentRequired }, regenerate: { .pending })
        await model.load()
        #expect(model.state == .loaded(.healthConsentRequired))
    }

    @Test func aFailedFirstLoadShowsTheRetryButAFailedPollKeepsTheAnalysis() async {
        let fail = Flag(true)
        let model = ActivityAnalysisModel(
            fetch: {
                if fail.value { throw ActivityAnalysisProblem.unavailable }
                return .pending
            }, regenerate: { .pending })
        await model.load()
        #expect(model.state == .failed)
        fail.value = false
        await model.load()
        fail.value = true
        await model.load()
        #expect(model.state == .loaded(.pending))
    }

    @Test func aRegenerateSupersedesAnOlderLoad() async {
        let gate = Gate()
        let model = ActivityAnalysisModel(
            fetch: {
                await gate.wait()
                return .none
            }, regenerate: { .pending })
        let load = Task { await model.load() }
        await gate.started()
        await model.regenerate()
        gate.open()
        await load.value
        #expect(model.state == .loaded(.pending))
    }

    @Test func pollsWhilePendingAndStopsWithItsTask() async {
        var fetches = 0
        let model = ActivityAnalysisModel(
            pollInterval: .milliseconds(10),
            fetch: {
                fetches += 1
                return fetches < 3 ? .pending : .ready("Done.")
            }, regenerate: { .pending })
        let run = Task { await model.run() }
        while model.state != .loaded(.ready("Done.")) { await Task.yield() }
        try? await Task.sleep(for: .milliseconds(50))
        run.cancel()
        await run.value
        #expect(fetches == 3)
    }
}

@MainActor private final class Flag {
    var value: Bool

    init(_ value: Bool) { self.value = value }
}

/// Holds a request until the test opens it, ignoring cancellation, like a response already on the wire.
@MainActor private final class Gate {
    private var isStarted = false
    private var isOpen = false

    func wait() async {
        isStarted = true
        while !isOpen { await Task.yield() }
    }

    func started() async {
        while !isStarted { await Task.yield() }
    }

    func open() { isOpen = true }
}
