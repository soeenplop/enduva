import Foundation

/// Keeps Apple Health in step with the diary (task 3.7b): writes entries' nutrients, water and weights logged in
/// Enduva, deletes the samples of deleted rows, and reads weights other apps saved.
///
/// Exactly once: every sample has a stable sync identifier (`HealthNutritionMapping`) and is saved with a strictly
/// increasing version (`HealthNutritionLedger.nextVersion`), so an edit replaces it. A ledger remembers what was
/// written, so unchanged samples aren't written again and a row that is gone has its samples deleted. Passes run one
/// at a time, so a pass can't write back a row a later one deleted. Weights read from Health are remembered by their HealthKit
/// id and never written back; Enduva's own weights are never read in.
public actor HealthNutritionSync {
    /// What one run did.
    public struct Report: Sendable, Equatable {
        public var saved = 0
        public var deleted = 0
        public var imported = 0
    }

    /// How far back weights are read.
    static let weightWindow: TimeInterval = 90 * 24 * 60 * 60
    /// Samples per HealthKit save.
    static let batch = 200

    private let engine: SyncEngine
    private let store: any HealthNutritionStoring
    private let file: URL?
    private let isAllowed: @Sendable () async -> Bool
    private let now: @Sendable () -> Date
    private let timeZone: @Sendable () -> TimeZone
    private var ledger: HealthNutritionLedger
    /// The last pass queued or running; the next one waits for it.
    private var tail: Task<Report?, Never>?
    /// A pass that is queued but hasn't started: refreshes meanwhile share it, as it reads the diary when it starts.
    private var queued: Task<Report?, Never>?

    /// `file` keeps the ledger across launches (nil: in memory). `isAllowed` is checked before every run: the
    /// health-data consent, Health access and a live session.
    public init(
        engine: SyncEngine, store: any HealthNutritionStoring, file: URL?,
        isAllowed: @escaping @Sendable () async -> Bool, now: @escaping @Sendable () -> Date = Date.init,
        timeZone: @escaping @Sendable () -> TimeZone = { .current }
    ) {
        self.engine = engine
        self.store = store
        self.file = file
        self.isAllowed = isAllowed
        self.now = now
        self.timeZone = timeZone
        let saved = file.flatMap { try? Data(contentsOf: $0) }
        ledger = saved.flatMap { try? JSONDecoder().decode(HealthNutritionLedger.self, from: $0) } ?? .init()
    }

    /// The account's ledger file, next to its sync store.
    public static func file(account: UUID) throws -> URL {
        try SyncEngine.storeURL(account).deletingLastPathComponent()
            .appending(path: "health-nutrition-\(account.uuidString.lowercased()).json")
    }

    /// Deletes an account's ledger, e.g. when the account is deleted. The samples stay in Health: they are the user's.
    public static func deleteLedger(account: UUID) {
        if let file = try? file(account: account) { try? FileManager.default.removeItem(at: file) }
    }

    /// Reads new weights, then writes and deletes samples until Health matches the diary. Nil when it isn't allowed.
    /// A failed save or delete is retried on the next run. A call during a pass gets a fresh pass after it.
    @discardableResult
    public func run() async -> Report? {
        if let queued { return await queued.value }
        let previous = tail
        let next = Task {
            _ = await previous?.value
            return await self.startQueued()
        }
        queued = next
        tail = next
        return await next.value
    }

    private func startQueued() async -> Report? {
        queued = nil
        return await pass()
    }

    private func pass() async -> Report? {
        guard await isAllowed() else { return nil }
        var report = Report()
        report.imported = await importWeights()
        guard await isAllowed() else { return report }
        guard let wanted = try? await wantedSamples() else { return report }
        var writable: Set<HealthNutritionKind> = []
        for kind in HealthNutritionKind.allCases where await store.canWrite(kind) { writable.insert(kind) }

        let changed = wanted.values.filter {
            writable.contains($0.kind) && ledger.written[$0.syncIdentifier]?.fingerprint != $0.fingerprint
        }
        for start in stride(from: 0, to: changed.count, by: Self.batch) {
            let samples = Array(changed[start..<min(start + Self.batch, changed.count)])
            guard await isAllowed() else { break }
            // Taken and stored before the save: a save that went through but threw must not reuse its version.
            let version = ledger.nextVersion(now: now())
            persist()
            guard (try? await store.save(samples, version: version)) != nil else { break }
            for sample in samples {
                ledger.written[sample.syncIdentifier] = .init(kind: sample.kind, fingerprint: sample.fingerprint)
            }
            report.saved += samples.count
        }

        report.deleted = await deleteGone(wanted: wanted, writable: writable)
        persist()
        return report
    }

    /// Deletes the samples of rows that are gone; returns how many.
    private func deleteGone(wanted: [String: HealthNutritionSample], writable: Set<HealthNutritionKind>) async -> Int {
        var deleted = 0
        let gone = Dictionary(grouping: ledger.written.filter { wanted[$0.key] == nil }, by: { $0.value.kind })
        for (kind, rows) in gone where writable.contains(kind) {
            let ids = rows.map(\.key)
            guard await isAllowed(), (try? await store.delete(kind, syncIdentifiers: ids)) != nil else { continue }
            for id in ids { ledger.written[id] = nil }
            deleted += ids.count
        }
        return deleted
    }

    /// Every sample the diary wants in Health now, unsent changes included, by sync identifier.
    private func wantedSamples() async throws -> [String: HealthNutritionSample] {
        let zone = timeZone()
        var samples: [HealthNutritionSample] = []
        for entry in try await engine.items(DiaryEntryEntity.self) {
            samples += HealthNutritionMapping.samples(entry: entry.id, entry.payload, timeZone: zone)
        }
        for water in try await engine.items(WaterEntryEntity.self) {
            if let sample = HealthNutritionMapping.sample(water: water.id, water.payload, timeZone: zone) {
                samples.append(sample)
            }
        }
        for metric in try await engine.items(BodyMetricEntity.self) {
            if let sample = HealthNutritionMapping.sample(metric: metric.id, metric.payload) { samples.append(sample) }
        }
        return Dictionary(samples.map { ($0.syncIdentifier, $0) }, uniquingKeysWith: { first, _ in first })
    }

    /// Logs the weights other apps saved to Health since the window began, each once.
    private func importWeights() async -> Int {
        guard let readings = try? await store.weights(since: now().addingTimeInterval(-Self.weightWindow)),
            let metrics = try? await engine.items(BodyMetricEntity.self)
        else { return 0 }
        let known = Set(metrics.compactMap(\.payload.externalId))
        var imported = 0
        for reading in readings.sorted(by: { $0.date < $1.date })
        where !reading.isEnduvas && !ledger.imported.contains(reading.uuid) {
            ledger.imported.insert(reading.uuid)
            let kg = (reading.kg * 100).rounded() / 100
            guard !known.contains(reading.uuid.uuidString), DiaryLimits.isWeight(kg) else { continue }
            // Consent or the session may have changed while Health was read.
            guard await isAllowed() else {
                ledger.imported.remove(reading.uuid)
                break
            }
            let metric = BodyMetricData(
                kind: .weight, value: kg, measuredAt: reading.date,
                timeZone: reading.timeZone ?? timeZone().identifier, source: .healthkit,
                externalId: reading.uuid.uuidString)
            guard (try? await engine.create(BodyMetricEntity.self, metric)) != nil else {
                ledger.imported.remove(reading.uuid)
                continue
            }
            imported += 1
        }
        persist()
        return imported
    }

    private func persist() {
        guard let file, let data = try? JSONEncoder().encode(ledger) else { return }
        try? FileManager.default.createDirectory(
            at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: file, options: .atomic)
    }
}

/// What `HealthNutritionSync` wrote to Health and read from it.
struct HealthNutritionLedger: Codable, Equatable {
    struct Written: Codable, Equatable {
        var kind: HealthNutritionKind
        var fingerprint: String
    }

    /// By sync identifier.
    var written: [String: Written] = [:]
    /// HealthKit ids of the weights read in.
    var imported: Set<UUID> = []
    /// The last `HKMetadataKeySyncVersion` given out.
    var version = 0

    /// A version above every earlier one, also after the clock went back. It starts from the clock, so a lost ledger
    /// (reinstall) still gives versions above the old ones unless the clock is behind as well.
    mutating func nextVersion(now: Date) -> Int {
        version = max(version + 1, Int(now.timeIntervalSince1970 * 1000))
        return version
    }
}
