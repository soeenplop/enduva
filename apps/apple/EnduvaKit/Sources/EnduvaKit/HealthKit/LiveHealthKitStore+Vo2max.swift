import Foundation
import HealthKit

extension LiveHealthKitStore {
    /// VO2max as Apple Health stores it.
    static let vo2maxUnit = HKUnit(from: "ml/kg*min")

    public func anchoredVo2max(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredVo2maxPage {
        let queryAnchor = Self.unarchiveAnchor(anchor)
        return try await withCheckedThrowingContinuation { continuation in
            let query = HKAnchoredObjectQuery(
                type: HKQuantityType(.vo2Max),
                predicate: nil,
                anchor: queryAnchor,
                limit: limit
            ) { _, samples, deletedObjects, newAnchor, error in
                if let error {
                    continuation.resume(throwing: error)
                    return
                }
                let readings = (samples as? [HKQuantitySample] ?? []).map {
                    HealthKitVo2maxSample(
                        id: $0.uuid, measuredAt: $0.startDate,
                        timeZoneIdentifier: $0.metadata?[HKMetadataKeyTimeZone] as? String,
                        value: $0.quantity.doubleValue(for: Self.vo2maxUnit))
                }
                let deleted = (deletedObjects ?? []).map(\.uuid)
                continuation.resume(
                    returning: HealthKitAnchoredVo2maxPage(
                        samples: readings, deletedIds: deleted, newAnchorData: Self.archiveAnchor(newAnchor),
                        rawCount: (samples?.count ?? 0) + deleted.count))
            }
            store.execute(query)
        }
    }
}
