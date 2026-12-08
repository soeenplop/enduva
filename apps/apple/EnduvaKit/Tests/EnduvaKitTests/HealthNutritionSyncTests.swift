import Foundation
import Testing

@testable import EnduvaKit

/// Apple Health in memory, with HealthKit's sync-identifier rule: a save replaces the sample with its identifier only
/// when its version is higher, and is dropped otherwise.
actor MockHealthNutritionStore: HealthNutritionStoring {
    struct Stored: Equatable {
        var sample: HealthNutritionSample
        var version: Int
    }

    private(set) var samples: [String: Stored] = [:]
    /// Weights other apps (or Enduva itself) saved, as reads return them.
    var foreignWeights: [HealthWeightReading] = []
    var denied: Set<HealthNutritionKind> = []
    var failSaves = false
    /// Holds the next `canWrite` until `release()`, to interleave a second pass.
    var hold = false
    private var held: [CheckedContinuation<Void, Never>] = []
    /// Runs while weights are read.
    var onWeights: (@Sendable () -> Void)?

    func canWrite(_ kind: HealthNutritionKind) async -> Bool {
        if hold {
            hold = false
            await withCheckedContinuation { held.append($0) }
        }
        return !denied.contains(kind)
    }

    var isHolding: Bool { !held.isEmpty }
    func setHold() { hold = true }
    func release() {
        held.forEach { $0.resume() }
        held = []
    }
    func setOnWeights(_ action: @escaping @Sendable () -> Void) { onWeights = action }

    func save(_ samples: [HealthNutritionSample], version: Int) throws {
        if failSaves { throw CancellationError() }
        for sample in samples where (self.samples[sample.syncIdentifier]?.version ?? .min) < version {
            self.samples[sample.syncIdentifier] = Stored(sample: sample, version: version)
        }
    }

    func delete(_ kind: HealthNutritionKind, syncIdentifiers: [String]) {
        for id in syncIdentifiers where samples[id]?.sample.kind == kind { samples[id] = nil }
    }

    /// Enduva's own samples come back as its own, like HealthKit's source revision.
    func weights(since date: Date) -> [HealthWeightReading] {
        onWeights?()
        let own = samples.values.filter { $0.sample.kind == .bodyMass }.map {
            HealthWeightReading(
                uuid: UUID(), kg: $0.sample.value, date: $0.sample.date, timeZone: nil,
                syncIdentifier: $0.sample.syncIdentifier, isOwn: true)
        }
        return (foreignWeights + own).filter { $0.date >= date }
    }

    func values(_ kind: HealthNutritionKind) -> [Double] {
        samples.values.filter { $0.sample.kind == kind }.map(\.sample.value).sorted()
    }

    func setDenied(_ kinds: Set<HealthNutritionKind>) { denied = kinds }
    func setFailSaves(_ fail: Bool) { failSaves = fail }
    func addForeignWeight(_ reading: HealthWeightReading) { foreignWeights.append(reading) }
}

@Suite struct HealthNutritionSyncTests {
    let clock = TestClock()
    let health = MockHealthNutritionStore()
    let engine: SyncEngine
    let diary: Diary
    let sync: HealthNutritionSync
    let day = "2027-01-15"
    let bread = LoggableFood(
        source: .off, ref: "4006381333931", name: "Bread", brand: nil, basis: .g,
        nutrients: DiaryNutrients(energyKcal: 250, protein: 8, fat: 0, carbohydrate: 48, salt: 1.25),
        servings: [])

    init() throws {
        engine = try device(FakeSyncServer(), clock: clock)
        diary = Diary(engine: engine, now: { [clock] in clock.now }, timeZone: { .gmt })
        sync = HealthNutritionSync(
            engine: engine, store: health, file: nil, isAllowed: { true }, now: { [clock] in clock.now },
            timeZone: { .gmt })
    }

    /// The next run's versions are later, as on a real clock.
    private func run() async -> HealthNutritionSync.Report? {
        clock.advance(days: 0.01)
        return await sync.run()
    }

    @Test func writesEachNutrientOnceAndAnEditReplacesIt() async throws {
        let id = try await diary.log(bread, .base(100), meal: .lunch, date: day, via: .barcode)
        #expect(try await engine.item(DiaryEntryEntity.self, id: id)?.payload.source == .barcode)

        let first = await run()
        // Energy, protein, carbs and sodium; the zero fat isn't written.
        #expect(first?.saved == 4)
        #expect(await health.values(.energy) == [250])
        #expect(await health.values(.sodium) == [0.5])
        #expect(await health.values(.fat).isEmpty)
        let lunch = try #require(await health.samples.values.first { $0.sample.kind == .energy })
        #expect(lunch.sample.date == Date(timeIntervalSince1970: 1_800_000_000 - 8 * 3600 + 12 * 3600))
        #expect(lunch.sample.foodName == "Bread")
        #expect(lunch.sample.syncIdentifier == "enduva.diary_entry.\(id.uuidString.lowercased()).energy")

        // Nothing changed: nothing is written again.
        #expect(await run()?.saved == 0)

        try await diary.edit(id, meal: .lunch, portion: .base(200), food: bread)
        #expect(await run()?.saved == 4)
        #expect(await health.values(.energy) == [500])
        #expect(await health.samples.count == 4)
    }

    @Test func deletingRowsRemovesTheirSamples() async throws {
        let entry = try await diary.log(bread, .base(100), meal: .dinner, date: day)
        let water = try await diary.addWater(ml: 250, date: day)
        try await diary.logWeight(kg: 72.5)
        await run()
        #expect(await health.values(.water) == [250])
        #expect(await health.values(.bodyMass) == [72.5])
        #expect(await health.samples.count == 6)

        try await diary.delete(entry)
        try await diary.deleteWater(water)
        let report = await run()
        #expect(report?.deleted == 5)
        #expect(await health.samples.values.map(\.sample.kind) == [.bodyMass])
    }

    @Test func readsForeignWeightsOnceAndNeverEchoesItsOwn() async throws {
        try await diary.logWeight(kg: 72.5)
        let scale = UUID()
        await health.addForeignWeight(
            HealthWeightReading(
                uuid: scale, kg: 71.8034, date: clock.now.addingTimeInterval(-3600), timeZone: "Europe/Berlin",
                syncIdentifier: nil, isOwn: false))
        // Enduva's weight from another device of the user's, synced through iCloud.
        await health.addForeignWeight(
            HealthWeightReading(
                uuid: UUID(), kg: 70, date: clock.now, timeZone: nil, syncIdentifier: "enduva.body_metric.x",
                isOwn: false))

        #expect(await run()?.imported == 1)
        #expect(await run()?.imported == 0)
        let weights = try await engine.items(BodyMetricEntity.self).map(\.payload)
        #expect(weights.count == 2)
        let read = try #require(weights.first { $0.source == .healthkit })
        #expect(read.value == 71.8 && read.externalId == scale.uuidString && read.timeZone == "Europe/Berlin")
        // Only the weight logged in Enduva is in Health, once; the one read from Health isn't written back.
        #expect(await health.values(.bodyMass) == [72.5])

        // Deleted in Enduva, it isn't read in again.
        let readId = try #require(
            try await engine.items(BodyMetricEntity.self).first { $0.payload.source == .healthkit })
        try await engine.delete(BodyMetricEntity.self, id: readId.id)
        #expect(await run()?.imported == 0)
    }

    @Test func leavesKindsItMayNotWriteAndRetriesAFailedSave() async throws {
        await health.setDenied([.protein])
        await health.setFailSaves(true)
        try await diary.log(bread, .base(100), meal: .breakfast, date: day)
        #expect(await run()?.saved == 0)

        await health.setFailSaves(false)
        #expect(await run()?.saved == 3)
        #expect(await health.values(.protein).isEmpty)
    }

    @Test func doesNothingWithoutConsentOrAccess() async throws {
        let blocked = HealthNutritionSync(engine: engine, store: health, file: nil, isAllowed: { false })
        try await diary.addWater(ml: 500, date: day)
        #expect(await blocked.run() == nil)
        #expect(await health.samples.isEmpty)
    }

    @Test func theLedgerSurvivesARelaunch() async throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "health-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: file) }
        let first = HealthNutritionSync(
            engine: engine, store: health, file: file, isAllowed: { true }, timeZone: { .gmt })
        let water = try await diary.addWater(ml: 500, date: day)
        #expect(await first.run()?.saved == 1)

        let relaunched = HealthNutritionSync(
            engine: engine, store: health, file: file, isAllowed: { true }, timeZone: { .gmt })
        #expect(await relaunched.run()?.saved == 0)
        try await diary.deleteWater(water)
        #expect(await relaunched.run()?.deleted == 1)
        #expect(await health.samples.isEmpty)
    }

    @Test func aPassDuringAnotherRunsAfterItSoADeleteWins() async throws {
        let id = try await diary.log(bread, .base(100), meal: .lunch, date: day)
        await health.setHold()
        async let first = sync.run()
        while await !health.isHolding { await Task.yield() }
        // The first pass read the entry; the delete and its refresh come while it waits.
        try await diary.delete(id)
        async let second = sync.run()
        for _ in 0..<20 { await Task.yield() }
        await health.release()
        _ = await (first, second)
        #expect(await health.samples.isEmpty)
    }

    @Test func anEditAfterTheClockWentBackStillReplacesTheSample() async throws {
        let id = try await diary.log(bread, .base(100), meal: .lunch, date: day)
        await run()
        clock.advance(days: -1)
        try await diary.edit(id, meal: .lunch, portion: .base(200), food: bread)
        #expect(await sync.run()?.saved == 4)
        #expect(await health.values(.energy) == [500])
    }

    @Test func doesNotImportAWeightOnceConsentEndsDuringTheRead() async throws {
        let allowed = ConsentFlag(true)
        let blocked = HealthNutritionSync(
            engine: engine, store: health, file: nil, isAllowed: { allowed.value }, now: { [clock] in clock.now })
        await health.addForeignWeight(
            HealthWeightReading(
                uuid: UUID(), kg: 70, date: clock.now, timeZone: nil, syncIdentifier: nil, isOwn: false))
        await health.setOnWeights { allowed.value = false }
        _ = await blocked.run()
        #expect(try await engine.items(BodyMetricEntity.self).isEmpty)
        // With consent back, the weight is read in after all.
        allowed.value = true
        await health.setOnWeights {}
        #expect(await blocked.run()?.imported == 1)
    }

    @Test func barcodesAreGtinsWithACheckDigit() {
        #expect(Barcode.gtin("4006381333931") == "4006381333931")
        #expect(Barcode.gtin("96385074") == "96385074")
        #expect(Barcode.gtin("4006381333932") == nil)
        #expect(Barcode.gtin("1234567") == nil)
        #expect(Barcode.gtin("abc") == nil)
    }
}

/// A thread-safe Bool for closures the sync calls.
private final class ConsentFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Bool
    init(_ value: Bool) { stored = value }
    var value: Bool {
        get { lock.withLock { stored } }
        set { lock.withLock { stored = newValue } }
    }
}
