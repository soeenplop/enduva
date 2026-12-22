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
        var accepted: [UUID] = []
        var generateError: (any Error)?
        var discardError: (any Error)?
        var acceptError: (any Error)?
        /// The draft left behind on an earlier visit.
        var draft: GeneratedPlan?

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
                },
                draft: { [unowned self] in draft },
                accept: { [unowned self] id in
                    if let acceptError { throw acceptError }
                    accepted.append(id)
                })
        }
    }

    static func earlier() -> GeneratedPlan {
        GeneratedPlan(id: UUID(), name: "Earlier", startDate: "2030-01-14", endDate: "2030-01-20", sessions: [])
    }

    @Test func keepsTheGeneratedPlan() async throws {
        let server = FakeServer()
        let model = PlanGenerationModel(today: "2030-01-07", requests: server.requests)
        await model.generate()
        let plan = try #require(model.plan)
        server.acceptError = PlanGenerationProblem.unavailable
        #expect(await model.keep() == nil)
        #expect(model.phase == .preview(plan) && model.keepFailed && server.accepted.isEmpty)
        server.acceptError = nil
        #expect(await model.keep() == plan)
        #expect(server.accepted == [plan.id] && !model.keepFailed && model.phase == .editing)
    }

    @Test func offersTheDraftLeftBehind() async throws {
        let server = FakeServer()
        let draft = Self.earlier()
        server.draft = draft
        let model = PlanGenerationModel(today: "2030-01-07", requests: server.requests)
        await model.load()
        #expect(model.phase == .resume(draft) && model.plan == nil && !model.canGenerate && !model.isBusy)
        model.continueDraft()
        #expect(model.phase == .preview(draft))
        #expect(await model.keep() == draft && server.accepted == [draft.id])
        // Looked for once per visit.
        await model.load()
        #expect(model.phase == .editing)
    }

    @Test func discardsTheDraftLeftBehind() async throws {
        let server = FakeServer()
        let draft = Self.earlier()
        server.draft = draft
        let model = PlanGenerationModel(today: "2030-01-07", requests: server.requests)
        await model.load()
        server.discardError = PlanGenerationProblem.unavailable
        await model.discard()
        #expect(model.phase == .resume(draft) && model.discardFailed)
        server.discardError = nil
        await model.discard()
        #expect(server.discarded == [draft.id] && model.phase == .editing && model.canGenerate)
    }

    @Test func continuingClearsAnEarlierDiscardFailure() async {
        let server = FakeServer()
        let draft = Self.earlier()
        server.draft = draft
        let model = PlanGenerationModel(today: "2030-01-07", requests: server.requests)
        await model.load()
        server.discardError = PlanGenerationProblem.unavailable
        await model.discard()
        #expect(model.phase == .resume(draft) && model.discardFailed)
        model.continueDraft()
        #expect(model.phase == .preview(draft) && !model.discardFailed)
    }

    @Test func startsAsOnAFirstVisitWithoutADraft() async {
        let server = FakeServer()
        let model = PlanGenerationModel(today: "2030-01-07", requests: server.requests)
        await model.load()
        #expect(model.phase == .editing)
        let failing = PlanGenerationModel(
            today: "2030-01-07",
            requests: .init(
                generate: { _ in throw PlanGenerationProblem.unavailable }, discard: { _ in },
                draft: { throw PlanGenerationProblem.unavailable }, accept: { _ in }))
        await failing.load()
        #expect(failing.phase == .editing && failing.problem == nil)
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
                discard: { _ in record() }, draft: { nil }, accept: { _ in }))
        let generation = try #require(model)
        await generation.generate()
        await generation.retry()
        await generation.discard()
        #expect(phases == ["generating", "discarding retry=true", "generating", "discarding retry=false"])
    }

    @Test func keepsTheResumeOfferOnScreenWhileDiscardingIt() async throws {
        struct DiscardSnapshot {
            let phase: PlanGenerationModel.Phase
            let plan: GeneratedPlan?
            let busy: Bool
        }
        let draft = PlanGenerationModelTests.earlier()
        var duringDiscard: DiscardSnapshot?
        var model: PlanGenerationModel?
        model = PlanGenerationModel(
            today: "2030-01-07",
            requests: .init(
                generate: { _ in throw PlanGenerationProblem.unavailable },
                discard: { _ in
                    let current = try #require(model)
                    // Continuing while discarding is in flight does not switch to the preview.
                    current.continueDraft()
                    duringDiscard = DiscardSnapshot(phase: current.phase, plan: current.plan, busy: current.isBusy)
                },
                draft: { draft },
                accept: { _ in }))
        let generation = try #require(model)
        await generation.load()
        await generation.discard()
        let recorded = try #require(duringDiscard)
        #expect(recorded.phase == .resume(draft, discarding: true))
        #expect(recorded.plan == nil && recorded.busy)
        #expect(generation.phase == .editing && generation.plan == nil && !generation.isBusy)
    }
}
