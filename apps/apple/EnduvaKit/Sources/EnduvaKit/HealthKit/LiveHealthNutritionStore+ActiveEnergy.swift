import Foundation
import HealthKit

extension LiveHealthNutritionStore: HealthActiveEnergyStoring {
    /// Sums `activeEnergyBurned` over one local day with a statistics query, which merges overlapping sources (iPhone
    /// and Watch) the way Health does. The caller gives the day's civil-midnight bounds, so DST days are 23 or 25
    /// hours; a sample counts on the day it starts, so none counts twice. Samples this app saved are left out, as with weights; a Watch workout's samples come from the Watch
    /// app's own source and count, as they are measured.
    public func activeEnergy(from start: Date, to end: Date) async throws -> Double? {
        let notOwn = NSCompoundPredicate(
            notPredicateWithSubpredicate: HKQuery.predicateForObjects(from: HKSource.default()))
        let predicate = NSCompoundPredicate(andPredicateWithSubpredicates: [
            HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate), notOwn,
        ])
        let query = HKStatisticsQueryDescriptor(
            predicate: .quantitySample(type: HKQuantityType(.activeEnergyBurned), predicate: predicate),
            options: .cumulativeSum)
        return try await query.result(for: healthStore)?.sumQuantity()?.doubleValue(for: .kilocalorie())
    }
}
