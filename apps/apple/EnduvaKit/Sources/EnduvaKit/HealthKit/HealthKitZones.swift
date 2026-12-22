import Foundation
import HealthKit

extension HealthKitStoreProtocol {
    public func preferredHeartRateZones() async -> [Double]? { nil }
}

extension LiveHealthKitStore {
    public func preferredHeartRateZones() async -> [Double]? {
        guard #available(iOS 27, watchOS 27, macOS 27, *),
            let configuration = try? await store.preferredWorkoutZoneConfiguration(for: HKQuantityType(.heartRate))
        else { return nil }
        let bpm = HKUnit.count().unitDivided(by: .minute())
        return HeartRateZoneSync.boundaries(
            configuration.zones.sorted { $0.index < $1.index }.map {
                $0.minimum?.doubleValue(for: bpm)
            })
    }
}

/// A missing or unreadable preference leaves the last successful import intact.
enum HeartRateZoneSync {
    static func boundaries(_ minima: [Double?]) -> [Double]? {
        guard minima.count == 5 else { return nil }
        let values = minima.dropFirst().compactMap { $0 }
        guard values.count == 4, values.allSatisfy({ (30...250).contains($0) }),
            zip(values, values.dropFirst()).allSatisfy({ $0 < $1 })
        else { return nil }
        return values
    }

    static func refresh(
        isolation: isolated (any Actor)? = #isolation,
        read: () async -> [Double]?,
        load: () async -> ThresholdsOutcome,
        check: () async throws -> Void,
        save: (String, [Double]) async -> Void
    ) async throws {
        try await check()
        guard let zones = await read() else { return }
        try await check()
        guard case .ok(let current) = await load(), !current.hasManualZones,
            current.hrZoneBoundaries != zones
        else { return }
        try await check()
        await save(current.date, zones)
    }
}
