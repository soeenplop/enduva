import Foundation
import HealthKit

extension LiveHealthNutritionStore: HealthActiveEnergyStoring {
    /// Sums `activeEnergyBurned` per local day with a statistics collection query, which merges overlapping sources
    /// (iPhone and Watch) the way Health does. Samples this app saved are left out, as with weights; a Watch workout's
    /// samples come from the Watch app's own source and count, as they are measured.
    public func dailyActiveEnergy(
        from start: Date, to end: Date, timeZone: TimeZone
    ) async throws -> [HealthActiveEnergyDay] {
        let notOwn = NSCompoundPredicate(
            notPredicateWithSubpredicate: HKQuery.predicateForObjects(from: HKSource.default()))
        let predicate = NSCompoundPredicate(andPredicateWithSubpredicates: [
            HKQuery.predicateForSamples(withStart: start, end: end), notOwn,
        ])
        let query = HKStatisticsCollectionQueryDescriptor(
            predicate: .quantitySample(type: HKQuantityType(.activeEnergyBurned), predicate: predicate),
            options: .cumulativeSum, anchorDate: start, intervalComponents: DateComponents(day: 1))
        var days: [HealthActiveEnergyDay] = []
        try await query.result(for: healthStore).enumerateStatistics(from: start, to: end) { statistics, _ in
            guard let sum = statistics.sumQuantity() else { return }
            days.append(
                HealthActiveEnergyDay(
                    date: DiaryMath.day(statistics.startDate, timeZone: timeZone),
                    kcal: sum.doubleValue(for: .kilocalorie())))
        }
        return days
    }
}
