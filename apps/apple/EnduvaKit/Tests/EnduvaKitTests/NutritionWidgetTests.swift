import Foundation
import Testing

@testable import EnduvaKit

/// The nutrition widgets' snapshot (task 3.10): what the app writes, the midnight rollover and clearing on sign-out.
@MainActor @Suite struct NutritionWidgetTests {
    let account = UUID()
    let other = UUID()
    let berlin = TimeZone(identifier: "Europe/Berlin")!
    let targets = NutritionWidgetSnapshot.Targets(kcal: 2_400, proteinG: 150, carbsG: 280, fatG: 80)

    private func snapshot(_ account: UUID, date: String = "2026-12-15", targets: NutritionWidgetSnapshot.Targets?)
        -> NutritionWidgetSnapshot
    {
        NutritionWidgetSnapshot(
            account: account, date: date, kcal: 1_234.4, proteinG: 80, carbsG: 120, fatG: 40, waterMl: 750,
            targets: targets)
    }

    private func store() -> NutritionWidgetStore {
        NutritionWidgetStore(file: FileManager.default.temporaryDirectory.appending(path: "widget-\(UUID()).json"))
    }

    @Test func totalsTheDiaryDayAndRoundsTheRemainingKcal() {
        let food = DiaryEntryData(
            date: "2026-12-15", meal: .lunch, name: "Pasta", nutrients: DiaryNutrients(energyKcal: 600.6, protein: 20),
            source: .manual)
        let water = WaterEntryData(date: "2026-12-15", amountMl: 500)
        let day = DiaryDay(
            date: "2026-12-15", entries: [SyncItem(id: UUID(), version: 1, payload: food, pending: true)],
            water: [SyncItem(id: UUID(), version: 1, payload: water, pending: false)])
        let snapshot = NutritionWidgetSnapshot(account: account, day: day, target: nil)
        #expect(snapshot.kcal == 600.6 && snapshot.proteinG == 20 && snapshot.fatG == 0 && snapshot.waterMl == 500)
        #expect(snapshot.remainingKcal == nil)
        #expect(snapshot.waterTargetMl == NutritionWidgetSnapshot.defaultWaterTargetMl)
        #expect(self.snapshot(account, targets: targets).remainingKcal == 2_400 - 1_234)
    }

    @Test func encodesAndDecodesThroughTheStore() throws {
        let store = store()
        #expect(store.read() == nil)
        let written = snapshot(account, targets: targets)
        try store.write(written)
        #expect(store.read() == written)
        store.clear()
        #expect(store.read() == nil)
        // Without an App Group container nothing is read or written.
        try NutritionWidgetStore(file: nil).write(written)
        #expect(NutritionWidgetStore(file: nil).read() == nil)
    }

    @Test func showsTheSnapshotUntilLocalMidnightAndNothingAfter() throws {
        // 23:30 in Berlin on 15 December.
        let now = try #require(ISO8601DateFormatter().date(from: "2026-12-15T22:30:00Z"))
        let today = snapshot(account, targets: targets)
        let entries = NutritionWidgetTimeline.entries(today, now: now, timeZone: berlin)
        #expect(entries.map(\.date) == [now, now.addingTimeInterval(30 * 60)])
        #expect(entries.map(\.snapshot) == [today, nil])
        // A snapshot of yesterday shows nothing, not yesterday's totals.
        let yesterday = snapshot(account, date: "2026-12-14", targets: targets)
        #expect(NutritionWidgetTimeline.entries(yesterday, now: now, timeZone: berlin).map(\.snapshot) == [nil, nil])
    }

    @Test func keepsTheDaysTargetsWhileTheyCantBeReadAndSkipsUnchangedWrites() {
        let store = store()
        var reloads = 0
        let publisher = NutritionWidgetPublisher(store: store) { reloads += 1 }
        publisher.bind(account: account)
        publisher.publish(snapshot(account, targets: targets), targetsKnown: true)
        var offline = snapshot(account, targets: nil)
        offline.waterMl = 1_000
        publisher.publish(offline, targetsKnown: false)
        #expect(store.read()?.targets == targets && store.read()?.waterMl == 1_000)
        publisher.publish(offline, targetsKnown: false)
        #expect(reloads == 2)
        // A new day doesn't carry over yesterday's targets.
        publisher.publish(snapshot(account, date: "2026-12-16", targets: nil), targetsKnown: false)
        #expect(store.read()?.targets == nil)
    }

    @Test func anAnswerWithoutATargetClearsTheStoredTargets() {
        let store = store()
        let publisher = NutritionWidgetPublisher(store: store) {}
        publisher.bind(account: account)
        publisher.publish(snapshot(account, targets: targets), targetsKnown: true)
        publisher.publish(snapshot(account, targets: nil), targetsKnown: true)
        #expect(store.read()?.targets == nil && store.read()?.kcal == 1_234.4)
    }

    /// The day comes from the diary's store, whatever a screen has loaded.
    @Test func publishesTodayFromTheDiarysStore() async throws {
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: FakeSyncServer())
        let diary = Diary(engine: engine)
        try await diary.quickAdd(
            name: nil, nutrients: DiaryNutrients(energyKcal: 500), meal: .breakfast, date: diary.today)
        try await diary.addWater(ml: 250, date: diary.today)
        let store = store()
        let publisher = NutritionWidgetPublisher(store: store) {}
        publisher.bind(account: account)
        await publisher.publish(today: diary, target: nil, targetsKnown: false)
        #expect(store.read()?.date == diary.today && store.read()?.kcal == 500 && store.read()?.waterMl == 250)
    }

    /// A cold launch opens the same account again: its snapshot, targets included, stays (#668).
    @Test func preparingTheSameAccountKeepsItsSnapshotAndAnotherRemovesIt() throws {
        let store = store()
        let stored = snapshot(account, targets: targets)
        try store.write(stored)
        let publisher = NutritionWidgetPublisher(store: store) {}
        publisher.prepare(for: account)
        #expect(store.read() == stored)
        publisher.bind(account: account)
        publisher.prepare(for: other)
        #expect(store.read() == nil)
        // Until the next account binds, a late write of the previous one is dropped.
        publisher.publish(stored, targetsKnown: true)
        #expect(store.read() == nil)
    }

    @Test func signOutClearsTheSnapshotAndDropsLateWritesOfTheOldAccount() {
        let store = store()
        let publisher = NutritionWidgetPublisher(store: store) {}
        publisher.bind(account: account)
        publisher.publish(snapshot(account, targets: targets), targetsKnown: true)
        publisher.clear()
        #expect(store.read() == nil)
        // A diary load of the signed-out account that finishes late writes nothing.
        publisher.publish(snapshot(account, targets: targets), targetsKnown: true)
        #expect(store.read() == nil)
        // Another account's writes are refused while this one is bound, and its snapshot is removed on binding.
        publisher.bind(account: other)
        publisher.publish(snapshot(account, targets: targets), targetsKnown: true)
        #expect(store.read() == nil)
        try? store.write(snapshot(account, targets: targets))
        let next = NutritionWidgetPublisher(store: store) {}
        next.bind(account: other)
        #expect(store.read() == nil)
    }
}
