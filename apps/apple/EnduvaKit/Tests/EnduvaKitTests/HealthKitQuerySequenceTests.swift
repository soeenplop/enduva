import Foundation
import Testing

@testable import EnduvaKit

/// `LiveHealthKitStore` runs the read checkpoint before every query, including the ones a previous answer triggers:
/// the per-route queries after the route list, and the fallback after an empty associated query.
@Suite struct HealthKitQuerySequenceTests {
    /// Counts gate passes and launched queries; the gate refuses once `allowed` passes are used up.
    final class Probe: @unchecked Sendable {
        private let lock = NSLock()
        private let allowed: Int
        private var passes = 0
        private var launched = 0

        init(allowed: Int) { self.allowed = allowed }

        var queries: Int { lock.withLock { launched } }

        func gate() throws {
            try lock.withLock {
                guard passes < allowed else { throw HealthKitImportError.consentRequired }
                passes += 1
            }
        }

        func launch() { lock.withLock { launched += 1 } }
    }

    @Test func aRefusalAfterTheRouteListLaunchesNoRouteQuery() async {
        let probe = Probe(allowed: 0)
        await #expect(throws: HealthKitImportError.consentRequired) {
            _ = try await HealthKitQuerySequence.each(
                ["route-1", "route-2"], gate: { try probe.gate() },
                query: { _ in
                    probe.launch()
                    return [1]
                })
        }
        #expect(probe.queries == 0)
    }

    @Test func aRefusalBetweenRoutesStopsTheRemainingRouteQueries() async {
        let probe = Probe(allowed: 1)
        await #expect(throws: HealthKitImportError.consentRequired) {
            _ = try await HealthKitQuerySequence.each(
                ["route-1", "route-2"], gate: { try probe.gate() },
                query: { _ in
                    probe.launch()
                    return [1]
                })
        }
        #expect(probe.queries == 1)
    }

    @Test func aRefusalAfterAnEmptyAssociatedQueryLaunchesNoFallback() async {
        let probe = Probe(allowed: 1)
        await #expect(throws: HealthKitImportError.consentRequired) {
            _ = try await HealthKitQuerySequence.associatedOrFallback(
                gate: { try probe.gate() },
                associated: {
                    probe.launch()
                    return [Int]()
                },
                fallback: {
                    probe.launch()
                    return [1]
                })
        }
        #expect(probe.queries == 1)
    }

    @Test func anAdmittedEmptyAssociatedQueryFallsBack() async throws {
        let probe = Probe(allowed: 2)
        let samples = try await HealthKitQuerySequence.associatedOrFallback(
            gate: { try probe.gate() },
            associated: {
                probe.launch()
                return [Int]()
            },
            fallback: {
                probe.launch()
                return [1]
            })
        #expect(samples == [1] && probe.queries == 2)
    }
}
