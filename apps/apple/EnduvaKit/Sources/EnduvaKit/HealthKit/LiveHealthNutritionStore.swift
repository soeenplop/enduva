import Foundation
import HealthKit

/// `HealthNutritionStoring` on `HKHealthStore`. Access is requested with the workout import
/// (`LiveHealthKitStore.shareTypes`), after the health-data consent.
public final class LiveHealthNutritionStore: HealthNutritionStoring, @unchecked Sendable {
    private let store: HKHealthStore
    private let bundleIdentifier: String
    /// For the active energy read in an extension.
    var healthStore: HKHealthStore { store }

    public init(store: HKHealthStore = HKHealthStore(), bundleIdentifier: String = Bundle.main.bundleIdentifier ?? "") {
        self.store = store
        self.bundleIdentifier = bundleIdentifier
    }

    static func type(_ kind: HealthNutritionKind) -> HKQuantityType {
        switch kind {
        case .energy: HKQuantityType(.dietaryEnergyConsumed)
        case .protein: HKQuantityType(.dietaryProtein)
        case .fat: HKQuantityType(.dietaryFatTotal)
        case .saturatedFat: HKQuantityType(.dietaryFatSaturated)
        case .carbohydrate: HKQuantityType(.dietaryCarbohydrates)
        case .sugar: HKQuantityType(.dietarySugar)
        case .fibre: HKQuantityType(.dietaryFiber)
        case .sodium: HKQuantityType(.dietarySodium)
        case .water: HKQuantityType(.dietaryWater)
        case .bodyMass: HKQuantityType(.bodyMass)
        }
    }

    static func unit(_ kind: HealthNutritionKind) -> HKUnit {
        switch kind {
        case .energy: .kilocalorie()
        case .water: .literUnit(with: .milli)
        case .bodyMass: .gramUnit(with: .kilo)
        default: .gram()
        }
    }

    public func canWrite(_ kind: HealthNutritionKind) async -> Bool {
        HKHealthStore.isHealthDataAvailable() && store.authorizationStatus(for: Self.type(kind)) == .sharingAuthorized
    }

    public func save(_ samples: [HealthNutritionSample], version: Int) async throws {
        let objects = samples.map { sample in
            var metadata: [String: Any] = [
                HKMetadataKeySyncIdentifier: sample.syncIdentifier, HKMetadataKeySyncVersion: version,
            ]
            if let name = sample.foodName { metadata[HKMetadataKeyFoodType] = name }
            return HKQuantitySample(
                type: Self.type(sample.kind),
                quantity: HKQuantity(unit: Self.unit(sample.kind), doubleValue: sample.value),
                start: sample.date, end: sample.date, metadata: metadata)
        }
        try await store.save(objects)
    }

    public func delete(_ kind: HealthNutritionKind, syncIdentifiers: [String]) async throws {
        let predicate = HKQuery.predicateForObjects(
            withMetadataKey: HKMetadataKeySyncIdentifier, allowedValues: syncIdentifiers)
        let store = store
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            store.deleteObjects(of: Self.type(kind), predicate: predicate) { _, _, error in
                if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
        }
    }

    public func weights(since date: Date) async throws -> [HealthWeightReading] {
        let query = HKSampleQueryDescriptor(
            predicates: [
                .quantitySample(
                    type: HKQuantityType(.bodyMass), predicate: HKQuery.predicateForSamples(withStart: date, end: nil))
            ],
            sortDescriptors: [])
        return try await query.result(for: store).map { sample in
            HealthWeightReading(
                uuid: sample.uuid, kg: sample.quantity.doubleValue(for: .gramUnit(with: .kilo)), date: sample.startDate,
                timeZone: sample.metadata?[HKMetadataKeyTimeZone] as? String,
                syncIdentifier: sample.metadata?[HKMetadataKeySyncIdentifier] as? String,
                isOwn: sample.sourceRevision.source.bundleIdentifier == bundleIdentifier)
        }
    }
}
