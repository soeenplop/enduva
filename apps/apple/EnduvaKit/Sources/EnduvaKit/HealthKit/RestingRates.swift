import EnduvaAPIClient
import Foundation
import HealthKit

extension HealthKitStoreProtocol {
    public func restingRates(since: Date?, before: Date, checkpoint: HealthKitReadCheckpoint) async throws -> [String:
        Double]
    { [:] }
}

extension LiveHealthKitStore {
    public func restingRates(since: Date?, before: Date, checkpoint: HealthKitReadCheckpoint) async throws -> [String:
        Double]
    {
        let types: Set<HKObjectType> = [HKQuantityType(.restingHeartRate)]
        guard let status = try? await store.statusForAuthorizationRequest(toShare: [], read: types) else { return [:] }
        if status == .shouldRequest {
            try await checkpoint()
            do { try await store.requestAuthorization(toShare: [], read: types) } catch { return [:] }
        }
        let predicate = HKQuery.predicateForSamples(withStart: since, end: before, options: .strictStartDate)
        let query = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: HKQuantityType(.restingHeartRate), predicate: predicate)],
            sortDescriptors: [])
        try await checkpoint()
        guard let samples = try? await query.result(for: store) else { return [:] }
        let unit = HKUnit.count().unitDivided(by: .minute())
        var values: [String: [Double]] = [:]
        for sample in samples {
            let bpm = sample.quantity.doubleValue(for: unit)
            guard (20...150).contains(bpm) else { continue }
            var calendar = Calendar(identifier: .gregorian)
            if let zone = sample.metadata?[HKMetadataKeyTimeZone] as? String, let tz = TimeZone(identifier: zone) {
                calendar.timeZone = tz
            }
            let day = TrainingLoadShaping.apiDay(sample.startDate, calendar: calendar)
            values[day, default: []].append(bpm)
        }
        return values.mapValues { $0.reduce(0, +) / Double($0.count) }
    }
}

extension HealthKitImporter {
    func refreshRestingRates(previous: Date?) async throws -> Date? {
        let calendar = Calendar(identifier: .gregorian)
        let start = calendar.startOfDay(for: now())
        guard let zoneSource, previous != start else { return previous }
        let since = previous.flatMap { calendar.date(byAdding: .day, value: -30, to: $0) }
        let today = TrainingLoadShaping.apiDay(start, calendar: calendar)
        let rates = try await healthStore.restingRates(since: since, before: start) {
            try await self.ensureActiveAndConsented()
        }
        let days = rates.keys.filter { $0 < today }.sorted()
        guard !days.isEmpty else { return previous }
        for index in stride(from: 0, to: days.count, by: 366) {
            try await ensureActiveAndConsented()
            let batch = days[index...].prefix(366).map {
                Components.Schemas.RestingHeartRateDay(date: $0, bpm: rates[$0]!)
            }
            guard
                case .ok = await zoneSource.save(validFrom: today, update: .init(restingDays: batch, appleHealth: true))
            else { return previous }
        }
        return start
    }
}
