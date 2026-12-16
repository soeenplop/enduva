import Foundation
import Observation

/// The "Create plan" screen (#652): choices → a generated plan as a preview → keep it, or discard it and try again. The
/// API saves the plan as a draft (#695) that no other screen shows: keeping accepts it, discarding deletes it, and one
/// left behind is offered again (`load()`) to continue with or discard.
@MainActor @Observable public final class PlanGenerationModel: Identifiable {
    public enum Phase: Equatable, Sendable {
        case editing
        case generating
        /// A draft from an earlier visit, offered to continue with or discard.
        case resume(GeneratedPlan, discarding: Bool = false)
        case preview(GeneratedPlan)
        /// Accepting the plan on screen.
        case keeping(GeneratedPlan)
        /// Deleting the plan on screen, before a retry when `retry` is set.
        case discarding(GeneratedPlan, retry: Bool)
    }

    /// The requests on the current session.
    public struct Requests: Sendable {
        let generate: @MainActor (PlanChoices) async throws -> GeneratedPlan
        let discard: @MainActor (UUID) async throws -> Void
        let draft: @MainActor () async throws -> GeneratedPlan?
        let accept: @MainActor (UUID) async throws -> Void

        public init(
            generate: @escaping @MainActor (PlanChoices) async throws -> GeneratedPlan,
            discard: @escaping @MainActor (UUID) async throws -> Void,
            draft: @escaping @MainActor () async throws -> GeneratedPlan?,
            accept: @escaping @MainActor (UUID) async throws -> Void
        ) {
            self.generate = generate
            self.discard = discard
            self.draft = draft
            self.accept = accept
        }

        /// Binds every request to `session`, so a model kept alive across an account switch can't generate, read, keep
        /// or delete under the next account.
        @MainActor public func bound(to session: UUID, isActive: @escaping @MainActor (UUID) -> Bool) -> Self {
            @MainActor func run<Value>(_ work: () async throws -> Value) async throws -> Value {
                guard isActive(session) else { throw CancellationError() }
                let value = try await work()
                guard isActive(session) else { throw CancellationError() }
                return value
            }
            let base = self
            return Self(
                generate: { choices in try await run { try await base.generate(choices) } },
                discard: { id in try await run { try await base.discard(id) } },
                draft: { try await run { try await base.draft() } },
                accept: { id in try await run { try await base.accept(id) } })
        }
    }

    public var choices: PlanChoices
    public private(set) var phase = Phase.editing
    /// Why the last generation failed; cleared by the next one.
    public private(set) var problem: PlanGenerationProblem?
    /// The last discard failed; the plan stays on screen.
    public private(set) var discardFailed = false
    /// The last keep failed; the plan stays on screen.
    public private(set) var keepFailed = false
    @ObservationIgnored private let requests: Requests
    @ObservationIgnored private var loaded = false

    public init(today: String, requests: Requests) {
        choices = PlanChoices.defaults(today: today)
        self.requests = requests
    }

    /// The plan on screen, while previewing, keeping or discarding it.
    public var plan: GeneratedPlan? {
        switch phase {
        case .preview(let plan), .keeping(let plan), .discarding(let plan, _): plan
        case .editing, .generating, .resume: nil
        }
    }

    public var isBusy: Bool {
        switch phase {
        case .generating, .keeping, .discarding, .resume(_, discarding: true): true
        case .editing, .resume(_, discarding: false), .preview: false
        }
    }

    public var canGenerate: Bool { phase == .editing && choices.isValid }

    /// Looks for a draft left behind, once; offers it while the choices are still being made. Without an answer the
    /// screen works as on a first visit.
    public func load() async {
        guard !loaded else { return }
        loaded = true
        guard let draft = try? await requests.draft(), phase == .editing else { return }
        phase = .resume(draft)
    }

    /// Shows the draft from an earlier visit to keep or discard.
    public func continueDraft() {
        guard case .resume(let plan, discarding: false) = phase else { return }
        discardFailed = false
        phase = .preview(plan)
    }

    /// Generates a plan from the choices and shows it.
    public func generate() async {
        guard canGenerate else { return }
        await run()
    }

    /// Accepts the plan on screen; returns it once it is an active plan.
    public func keep() async -> GeneratedPlan? {
        guard case .preview(let plan) = phase else { return nil }
        phase = .keeping(plan)
        keepFailed = false
        discardFailed = false
        do {
            try await requests.accept(plan.id)
            phase = .editing
            return plan
        } catch {
            phase = .preview(plan)
            keepFailed = !(error is CancellationError)
            return nil
        }
    }

    /// Deletes the plan on screen (or the draft offered) and goes back to the choices.
    public func discard() async {
        _ = await discardPlan(retry: false)
    }

    /// Deletes the plan on screen and generates a new one from the same choices.
    public func retry() async {
        guard await discardPlan(retry: true) else { return }
        await run()
    }

    private func run() async {
        phase = .generating
        problem = nil
        do {
            phase = .preview(try await requests.generate(choices))
        } catch {
            phase = .editing
            guard !(error is CancellationError) else { return }
            problem = error as? PlanGenerationProblem ?? .unavailable
        }
    }

    private func discardPlan(retry: Bool) async -> Bool {
        let before = phase
        let plan: GeneratedPlan
        switch before {
        case .preview(let shown):
            plan = shown
            phase = .discarding(plan, retry: retry)
        case .resume(let shown, discarding: false) where !retry:
            plan = shown
            phase = .resume(plan, discarding: true)
        default:
            return false
        }
        discardFailed = false
        keepFailed = false
        do {
            try await requests.discard(plan.id)
            phase = .editing
            return true
        } catch {
            phase = before
            discardFailed = !(error is CancellationError)
            return false
        }
    }
}
