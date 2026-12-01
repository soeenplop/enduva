import Foundation

/// The order in which `LiveHealthKitStore` dispatches the queries of one workout, with `gate` (cancellation plus the
/// read checkpoint) run before every single query, including the ones a previous answer triggers. Kept free of
/// HealthKit types so the sequencing can be tested without a health store.
enum HealthKitQuerySequence {
    /// Runs `query` for each of `items` in order, passing `gate` before each one.
    static func each<Item, Point>(
        _ items: [Item],
        gate: HealthKitReadCheckpoint,
        query: (Item) async throws -> [Point]
    ) async throws -> [Point] {
        var points: [Point] = []
        for item in items {
            try await gate()
            points += try await query(item)
        }
        return points
    }

    /// Runs `associated`, then `fallback` only if that returned nothing, passing `gate` before each query.
    static func associatedOrFallback<Sample>(
        gate: HealthKitReadCheckpoint,
        associated: () async throws -> [Sample],
        fallback: (() async throws -> [Sample])?
    ) async throws -> [Sample] {
        try await gate()
        let samples = try await associated()
        guard samples.isEmpty, let fallback else { return samples }
        try await gate()
        return try await fallback()
    }
}
