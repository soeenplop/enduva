import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

@Suite struct PlanChoicesTests {
    @Test func startsOnTheNextMonday() {
        #expect(PlanChoices.defaults(today: "2030-01-07").startDate == "2030-01-07")
        #expect(PlanChoices.defaults(today: "2030-01-08").startDate == "2030-01-14")
        #expect(PlanChoices.defaults(today: "2030-01-13").startDate == "2030-01-14")
        #expect(PlanChoices.defaults(today: "2030-01-08").isValid)
    }

    @Test func keepsTheSportsValid() {
        var choices = PlanChoices(sports: [.ride], startDate: "2030-01-07")
        choices.setFocus(.strength)
        #expect(choices.sports.isEmpty && choices.isValid)
        choices.setFocus(.hybrid)
        #expect(choices.sports == [.run] && choices.isValid)
        choices.toggle(.ride)
        choices.toggle(.swim_pool)
        choices.toggle(.hike)
        #expect(choices.sports == [.run, .ride, .swim_pool])
        choices.toggle(.run)
        choices.toggle(.ride)
        choices.toggle(.swim_pool)
        #expect(!choices.isValid)
    }

    @Test func sendsABlankGoalAsNone() {
        var choices = PlanChoices(startDate: "2030-01-07", goal: "  ")
        #expect(choices.request.goal == nil)
        choices.goal = " 10 km "
        #expect(choices.request.goal == "10 km")
        #expect(choices.request.sports == [.run])
    }
}

@Suite struct GeneratedPlanTests {
    @Test func splitsThePlanIntoWeeksFromItsFirstDay() {
        let (run, long) = (UUID(), UUID())
        let plan = GeneratedPlan(
            id: UUID(), name: "Base", startDate: "2030-01-09", endDate: "2030-01-22",
            sessions: [
                PlannedSessionItem(id: run, day: "2030-01-09", kind: .endurance(.run)),
                PlannedSessionItem(id: long, day: "2030-01-16", kind: .endurance(.run)),
            ])
        let weeks = plan.weeks
        #expect(weeks.count == 2)
        #expect(weeks.map(\.count) == [7, 7])
        #expect(weeks[0][0].day == "2030-01-09" && weeks[0][0].sessions.map(\.id) == [run])
        #expect(weeks[1][0].day == "2030-01-16" && weeks[1][0].sessions.map(\.id) == [long])
        #expect(weeks[1][6].day == "2030-01-22")
    }

    @Test func mapsTheProblemCodes() {
        #expect(APIPlanGenerationSource.problem(code: "ai_quota_exceeded") == .quotaExceeded)
        #expect(APIPlanGenerationSource.problem(code: "ai_consent_required") == .consentRequired)
        #expect(APIPlanGenerationSource.problem(code: "consent_required") == .healthConsentRequired)
        #expect(APIPlanGenerationSource.problem(code: "ai_unavailable") == .notConfigured)
        #expect(APIPlanGenerationSource.problem(code: "rate_limited") == .busy)
        #expect(APIPlanGenerationSource.problem(code: "ai_output_invalid") == .invalidOutput)
        #expect(APIPlanGenerationSource.problem(code: nil) == .unavailable)
    }
}

@MainActor @Suite struct PlanGenerationModelTests {
    @MainActor final class FakeServer {
        var generated: [PlanChoices] = []
        var discarded: [UUID] = []
        var generateError: (any Error)?
        var discardError: (any Error)?

        var requests: PlanGenerationModel.Requests {
            PlanGenerationModel.Requests(
                generate: { [unowned self] choices in
                    generated.append(choices)
                    if let generateError { throw generateError }
                    return GeneratedPlan(
                        id: UUID(), name: "Plan \(generated.count)", startDate: choices.startDate,
                        endDate: PlanDays.add(choices.weeks * 7 - 1, to: choices.startDate),
                        sessions: [PlannedSessionItem(id: UUID(), day: choices.startDate, kind: .endurance(.run))])
                },
                discard: { [unowned self] id in
                    if let discardError { throw discardError }
                    discarded.append(id)
                })
        }
    }

    @Test func generatesAndPreviewsAPlan() async throws {
        let server = FakeServer()
        let model = PlanGenerationModel(today: "2030-01-08", requests: server.requests)
        model.choices.weeks = 2
        #expect(model.canGenerate)
        await model.generate()
        let plan = try #require(model.plan)
        #expect(plan.name == "Plan 1" && plan.startDate == "2030-01-14" && plan.weeks.count == 2)
        #expect(!model.canGenerate && !model.isBusy && model.problem == nil)
        await model.generate()
        #expect(server.generated.count == 1)
    }

    @Test func discardsAndRetries() async throws {
        let server = FakeServer()
        let model = PlanGenerationModel(today: "2030-01-07", requests: server.requests)
        await model.generate()
        let first = try #require(model.plan)
        await model.retry()
        let second = try #require(model.plan)
        #expect(server.discarded == [first.id] && second.name == "Plan 2")
        await model.discard()
        #expect(server.discarded == [first.id, second.id])
        #expect(model.phase == .editing && model.plan == nil && model.canGenerate)
    }

    @Test func keepsThePlanWhenDiscardingFails() async throws {
        let server = FakeServer()
        let model = PlanGenerationModel(today: "2030-01-07", requests: server.requests)
        await model.generate()
        let plan = try #require(model.plan)
        server.discardError = PlanGenerationProblem.unavailable
        await model.retry()
        #expect(model.phase == .preview(plan) && model.discardFailed)
        #expect(server.generated.count == 1)
        server.discardError = nil
        await model.discard()
        #expect(model.phase == .editing && !model.discardFailed)
    }

    @Test func showsWhyGeneratingFailed() async {
        let server = FakeServer()
        let model = PlanGenerationModel(today: "2030-01-07", requests: server.requests)
        for problem in [PlanGenerationProblem.consentRequired, .quotaExceeded, .invalidOutput] {
            server.generateError = problem
            await model.generate()
            #expect(model.problem == problem && model.phase == .editing)
        }
        server.generateError = URLError(.notConnectedToInternet)
        await model.generate()
        #expect(model.problem == .unavailable)
        server.generateError = nil
        await model.generate()
        #expect(model.problem == nil && model.plan != nil)
    }

    @Test func refusesInvalidChoices() async {
        let server = FakeServer()
        let model = PlanGenerationModel(today: "2030-01-07", requests: server.requests)
        model.choices.sports = []
        #expect(!model.canGenerate)
        await model.generate()
        #expect(server.generated.isEmpty)
    }

    @Test func boundRequestsStopAfterTheSessionEnds() async {
        let server = FakeServer()
        let model = PlanGenerationModel(
            today: "2030-01-07", requests: server.requests.bound(to: UUID(), isActive: { _ in false }))
        await model.generate()
        #expect(server.generated.isEmpty && model.problem == nil && model.phase == .editing)
    }
}

@Suite struct PlanGoalLimitTests {
    @Test func cutsTheGoalToTheAPILimit() {
        var choices = PlanChoices(startDate: "2030-01-07")
        choices.goal = String(repeating: "a", count: 400)
        #expect(choices.goal.utf16.count == PlanChoices.maxGoalLength && choices.isValid)
        // 🏃 is two UTF-16 code units, as the API counts them.
        choices.goal = String(repeating: "🏃", count: 200)
        #expect(choices.goal.utf16.count == PlanChoices.maxGoalLength && choices.isValid)
    }
}

@MainActor @Suite struct PlanDiscardPhaseTests {
    @Test func showsDiscardingBeforeTheRetryGenerates() async throws {
        var phases: [String] = []
        var model: PlanGenerationModel?
        func record() {
            switch model?.phase {
            case .discarding(_, let retry): phases.append("discarding retry=\(retry)")
            case .generating: phases.append("generating")
            default: phases.append("other")
            }
        }
        model = PlanGenerationModel(
            today: "2030-01-07",
            requests: .init(
                generate: { choices in
                    record()
                    return GeneratedPlan(
                        id: UUID(), name: "Plan", startDate: choices.startDate, endDate: choices.startDate,
                        sessions: [])
                },
                discard: { _ in record() }))
        let generation = try #require(model)
        await generation.generate()
        await generation.retry()
        await generation.discard()
        #expect(phases == ["generating", "discarding retry=true", "generating", "discarding retry=false"])
    }
}
