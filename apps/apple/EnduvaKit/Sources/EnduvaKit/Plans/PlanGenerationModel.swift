import Foundation
import Observation

/// The "Create plan" screen (#652): choices → a generated plan as a preview → keep it, or discard it and try again. The
/// API saves the plan when it generates it, so keeping it needs no request and discarding deletes it.
@MainActor @Observable public final class PlanGenerationModel: Identifiable {
    public enum Phase: Equatable, Sendable {
        case editing
        case generating
        case preview(GeneratedPlan)
        /// Deleting the plan on screen, before a retry when `retry` is set.
        case discarding(GeneratedPlan, retry: Bool)
    }

    /// The requests on the current session.
    public struct Requests: Sendable {
        let generate: @MainActor (PlanChoices) async throws -> GeneratedPlan
        let discard: @MainActor (UUID) async throws -> Void

        public init(
            generate: @escaping @MainActor (PlanChoices) async throws -> GeneratedPlan,
            discard: @escaping @MainActor (UUID) async throws -> Void
        ) {
            self.generate = generate
            self.discard = discard
        }

        /// Binds every request to `session`, so a model kept alive across an account switch can't generate or delete
        /// under the next account.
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
                discard: { id in try await run { try await base.discard(id) } })
        }
    }

    public var choices: PlanChoices
    public private(set) var phase = Phase.editing
    /// Why the last generation failed; cleared by the next one.
    public private(set) var problem: PlanGenerationProblem?
    /// The last discard failed; the plan stays on screen.
    public private(set) var discardFailed = false
    @ObservationIgnored private let requests: Requests

    public init(today: String, requests: Requests) {
        choices = PlanChoices.defaults(today: today)
        self.requests = requests
    }

    /// The plan on screen, while previewing or discarding it.
    public var plan: GeneratedPlan? {
        switch phase {
        case .preview(let plan), .discarding(let plan, _): plan
        case .editing, .generating: nil
        }
    }

    public var isBusy: Bool {
        switch phase {
        case .generating, .discarding: true
        case .editing, .preview: false
        }
    }

    public var canGenerate: Bool { phase == .editing && choices.isValid }

    /// Generates a plan from the choices and shows it.
    public func generate() async {
        guard canGenerate else { return }
        await run()
    }

    /// Deletes the plan on screen and goes back to the choices.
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
        guard case .preview(let plan) = phase else { return false }
        phase = .discarding(plan, retry: retry)
        discardFailed = false
        do {
            try await requests.discard(plan.id)
            phase = .editing
            return true
        } catch {
            phase = .preview(plan)
            discardFailed = !(error is CancellationError)
            return false
        }
    }
}
