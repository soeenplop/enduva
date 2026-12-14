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

    /// Optional access is independent of the existing workout and nutrition authorization gate.
    public func prepareRestingEnergy() async throws {
        let types: Set<HKObjectType> = [HKQuantityType(.basalEnergyBurned)]
        if try await healthStore.statusForAuthorizationRequest(toShare: [], read: types) == .shouldRequest {
            try await healthStore.requestAuthorization(toShare: [], read: types)
        }
    }

    /// Require resting energy in every hour of the completed civil day, including overnight.
    public func restingEnergy(from start: Date, to end: Date) async throws -> Double? {
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end)
        let query = HKStatisticsCollectionQueryDescriptor(
            predicate: .quantitySample(type: HKQuantityType(.basalEnergyBurned), predicate: predicate),
            options: .cumulativeSum, anchorDate: start, intervalComponents: DateComponents(hour: 1))
        let collection = try await query.result(for: healthStore)
        var total = 0.0
        var hour = start
        while hour < end {
            guard let value = collection.statistics(for: hour)?.sumQuantity()?.doubleValue(for: .kilocalorie()),
                value > 0
            else { return nil }
            total += value
            hour = hour.addingTimeInterval(3600)
        }
        return total
    }
}
