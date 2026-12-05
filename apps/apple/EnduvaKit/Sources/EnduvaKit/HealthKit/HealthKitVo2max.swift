import EnduvaAPIClient
import Foundation
import os

/// Only outcomes: never VO2max values or sample ids.
private let log = Logger(subsystem: "de.enduva", category: "healthkit")

public typealias Vo2maxReadingData = Components.Schemas.Vo2maxReadingData

/// The synced `vo2max_reading` entity (task 1.13): a device VO2max value. Its id is the HealthKit sample UUID, so a
/// sample is stored once however often it is read.
public enum Vo2maxReadingEntity: SyncEntity {
    public typealias Payload = Vo2maxReadingData
    public static let key = "vo2max_reading"
}

/// One HealthKit `vo2Max` sample, free of HealthKit types.
public struct HealthKitVo2maxSample: Equatable, Sendable {
    public let id: UUID
    public let measuredAt: Date
    public let timeZoneIdentifier: String?
    /// ml/kg/min
    public let value: Double

    public init(id: UUID, measuredAt: Date, timeZoneIdentifier: String?, value: Double) {
        self.id = id
        self.measuredAt = measuredAt
        self.timeZoneIdentifier = timeZoneIdentifier
        self.value = value
    }
}

/// One page of the anchored `vo2Max` query: new samples and the ids of deleted ones.
public struct HealthKitAnchoredVo2maxPage: Equatable, Sendable {
    public let samples: [HealthKitVo2maxSample]
    public let deletedIds: [UUID]
    public let newAnchorData: Data?
    public let rawCount: Int

    public init(samples: [HealthKitVo2maxSample], deletedIds: [UUID] = [], newAnchorData: Data?, rawCount: Int? = nil) {
        self.samples = samples
        self.deletedIds = deletedIds
        self.newAnchorData = newAnchorData
        self.rawCount = rawCount ?? (samples.count + deletedIds.count)
    }
}

enum HealthKitVo2maxMapper {
    /// The values the API accepts (ml/kg/min).
    static let validRange = 10.0...100.0

    /// The reading for a sample, `nil` for a value the API would reject.
    static func reading(_ sample: HealthKitVo2maxSample, fallbackTimeZone: TimeZone = .current) -> Vo2maxReadingData? {
        guard validRange.contains(sample.value) else { return nil }
        let zone = sample.timeZoneIdentifier.flatMap(TimeZone.init(identifier:)) ?? fallbackTimeZone
        return Vo2maxReadingData(
            measuredAt: sample.measuredAt, timeZone: zone.identifier, value: sample.value, source: .apple_health,
            externalId: sample.id.uuidString.lowercased())
    }
}

extension HealthKitImporter {
    /// Imports new and deleted `vo2Max` samples page by page, moving the anchor only past samples stored in the outbox.
    /// A failed VO2max query ends only this step: the workout sync goes on and the next pass retries from the anchor.
    func importAnchoredVo2max(_ session: inout CatchUpSession) async throws {
        for _ in 0..<options.maxPages {
            try await ensureActiveAndConsented()
            let page: HealthKitAnchoredVo2maxPage
            do {
                page = try await healthStore.anchoredVo2max(
                    anchor: session.state.vo2maxAnchorData, limit: options.pageSize)
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                log.error("vo2max query failed")
                return
            }
            try await ensureActiveAndConsented()
            try await storeVo2max(page)
            session.state.vo2maxAnchorData = page.newAnchorData
            try stateStore.save(session.state)
            if page.rawCount < options.pageSize { break }
        }
    }

    /// Creates a reading per new sample and deletes the readings of deleted samples. Idempotent: a sample whose id is
    /// already known (stored here, pulled from another install, or deleted) is skipped. Session and consent are checked
    /// again right before each write, so a withdrawal during a page stops it.
    func storeVo2max(_ page: HealthKitAnchoredVo2maxPage) async throws {
        for sample in page.samples {
            guard try await syncEngine.rowState(Vo2maxReadingEntity.self, id: sample.id) == .absent,
                let reading = HealthKitVo2maxMapper.reading(sample)
            else { continue }
            try await ensureActiveAndConsented()
            try await syncEngine.create(Vo2maxReadingEntity.self, id: sample.id, reading)
        }
        for id in page.deletedIds {
            guard try await syncEngine.rowState(Vo2maxReadingEntity.self, id: id) == .live else { continue }
            try await ensureActiveAndConsented()
            try await syncEngine.delete(Vo2maxReadingEntity.self, id: id)
        }
    }
}
