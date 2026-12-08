import Foundation
import Testing

@testable import EnduvaKit

/// The diary's snapshot arithmetic, the same as the web's (`apps/web/src/nutrition/diary.ts`).
@Suite struct DiaryMathTests {
    let oats = DiaryNutrients(energyKcal: 372, protein: 13.5, fat: 7, carbohydrate: 58.7, salt: nil)

    @Test func scalesPer100ToTheAmountWithTwoDecimals() {
        let snapshot = DiaryMath.snapshot(per100: DiaryNutrients(energyKcal: 149, protein: 1.234), amount: 1)
        #expect(snapshot.energyKcal == 1.49 && snapshot.protein == 0.01)
        #expect(snapshot.salt == nil)
        #expect(DiaryMath.snapshot(per100: oats, amount: 50).energyKcal == 186)
    }

    @Test func keepsTheStoredSnapshotWhileTheAmountStaysTheSame() {
        let stored = DiaryNutrients(energyKcal: 999)
        #expect(DiaryMath.editedSnapshot(stored: stored, oldAmount: 50, amount: 50, per100: oats) == stored)
    }

    @Test func recomputesFromTheFoodOrScalesTheSnapshotWhenTheAmountChanges() {
        let stored = DiaryNutrients(energyKcal: 200, protein: 10)
        #expect(DiaryMath.editedSnapshot(stored: stored, oldAmount: 50, amount: 100, per100: oats).energyKcal == 372)
        let scaled = DiaryMath.editedSnapshot(stored: stored, oldAmount: 50, amount: 75, per100: nil)
        #expect(scaled.energyKcal == 300 && scaled.protein == 15)
    }

    @Test func servingsRoundToATenthOfAGram() {
        let food = LoggableFood(
            source: .bls, ref: "X", name: "Bread", brand: nil, basis: .g, nutrients: oats,
            servings: [.init(unit: .slice, grams: 33.33)])
        #expect(Portion.serving(.slice, count: 3).amount(of: food) == 100)
        #expect(Portion.serving(.cup, count: 1).amount(of: food) == nil)
        #expect(Portion.base(42).amount(of: food) == 42)
    }

    @Test func totalsLeaveNutrientsNoEntryKnowsUnknown() {
        let total = DiaryMath.total([DiaryNutrients(energyKcal: 100.005), DiaryNutrients(energyKcal: 50, fat: 2)])
        #expect(total.energyKcal == 150.01 && total.fat == 2 && total.protein == nil)
    }

    @Test func daysAreCalendarDaysInTheTimeZone() {
        let date = Date(timeIntervalSince1970: 1_800_000_000)  // 2027-01-15 08:00 UTC
        #expect(DiaryMath.day(date, timeZone: .gmt) == "2027-01-15")
        #expect(DiaryMath.day(date, timeZone: TimeZone(identifier: "Pacific/Honolulu")!) == "2027-01-14")
        #expect(DiaryMath.addDays("2027-01-01", -1) == "2026-12-31")
        #expect(DiaryMath.date("2026-02-31") == nil)
    }

    @Test func diaryEntitiesAreHealthDataAndFoodsAreNot() {
        func mutation(_ key: String) -> SyncMutation {
            SyncMutation(
                mutationId: UUID(), entity: key, entityId: UUID(), op: .upsert, baseVersion: nil, payload: nil,
                clientTime: .now)
        }
        for key in [DiaryEntryEntity.key, WaterEntryEntity.key, BodyMetricEntity.key] {
            #expect(HealthDataSendGate.carriesHealthData([mutation(key)]))
        }
        #expect(
            !HealthDataSendGate.carriesHealthData([mutation(CustomFoodEntity.key), mutation(FavouriteFoodEntity.key)]))
    }
}

/// The diary on the sync store: logged offline, sent on reconnect, and the server ends up with what the device shows.
@Suite struct DiaryOfflineTests {
    let clock = TestClock()
    let server = FakeSyncServer()
    let engine: SyncEngine
    let diary: Diary
    let day = "2027-01-15"
    let bread = LoggableFood(
        source: .bls, ref: "B100", name: "Bread", brand: nil, basis: .g,
        nutrients: DiaryNutrients(energyKcal: 250, protein: 8, carbohydrate: 48),
        servings: [.init(unit: .slice, grams: 40)])

    init() throws {
        engine = try device(server, clock: clock)
        diary = Diary(engine: engine, now: { [clock] in clock.now }, timeZone: { .gmt })
    }

    /// The server's live rows of an entity, decoded.
    private func serverRows<E: SyncEntity>(_: E.Type) async -> [UUID: E.Payload] where E.Payload: Equatable {
        await server.rows.filter { $0.key.entity == E.key && !$0.value.deleted }
            .reduce(into: [:]) { rows, row in rows[row.key.id] = row.value.data.flatMap { try? E.decode($0) } }
    }

    private func localRows<E: SyncEntity>(_: E.Type) async throws -> [UUID: E.Payload] {
        Dictionary(uniqueKeysWithValues: try await engine.items(E.self).map { ($0.id, $0.payload) })
    }

    @Test func addsEditsAndDeletesOfflineAndTheServerMatchesAfterReconnecting() async throws {
        await server.setOffline(true)
        #expect(diary.today == day)

        let toast = try await diary.log(bread, .serving(.slice, count: 2), meal: .breakfast, date: day)
        let lunch = try await diary.log(bread, .base(100), meal: .lunch, date: day)
        let pizza = try await diary.quickAdd(
            name: "Pizza", nutrients: DiaryNutrients(energyKcal: 800), meal: .dinner, date: day)
        let water = try await diary.addWater(ml: 250, date: day)
        try await diary.addWater(ml: 500, date: day)
        let custom = try await diary.saveCustomFood(
            nil,
            CustomFoodData(
                name: "Protein shake", basis: .ml, nutrients: DiaryNutrients(energyKcal: 60), origin: .manual))
        try await diary.toggleFavourite(bread)
        try await diary.logWeight(kg: 72.5)

        // Edits: another meal keeps the snapshot, another amount recomputes it from the food.
        try await diary.edit(toast, meal: .snack, portion: .serving(.slice, count: 2), food: bread)
        try await diary.edit(lunch, meal: .lunch, portion: .base(150), food: bread)
        try await diary.editQuickAdd(pizza, name: "Pizza", nutrients: DiaryNutrients(energyKcal: 900), meal: .dinner)
        try await diary.deleteWater(water)
        try await diary.log(
            LoggableFood(custom: custom, try #require(try await diary.customFoods().first).payload), .base(300),
            meal: .snack, date: day)
        try await diary.delete(pizza)

        #expect(await engine.sync() == .offline)
        #expect(try await engine.pendingCount() > 0)
        let local = try await diary.day(day)
        #expect(local.entries(of: .snack).map(\.payload.nutrients.energyKcal) == [200, 180])
        #expect(local.entries(of: .lunch).first?.payload.nutrients.energyKcal == 375)
        #expect(local.entries(of: .dinner).isEmpty && local.waterMl == 500)
        #expect(local.totals.energyKcal == 755)

        await server.setOffline(false)
        #expect(await engine.sync() == .synced)
        #expect(try await engine.pendingCount() == 0)
        #expect(await serverRows(DiaryEntryEntity.self) == (try await localRows(DiaryEntryEntity.self)))
        #expect(await serverRows(WaterEntryEntity.self) == (try await localRows(WaterEntryEntity.self)))
        #expect(await serverRows(CustomFoodEntity.self) == (try await localRows(CustomFoodEntity.self)))
        #expect(await serverRows(FavouriteFoodEntity.self) == (try await localRows(FavouriteFoodEntity.self)))
        #expect(await serverRows(BodyMetricEntity.self).values.map(\.value) == [72.5])
        #expect(await serverRows(DiaryEntryEntity.self).count == 3)

        // Another device pulls the same day.
        let other = Diary(engine: try device(server, clock: clock), now: { [clock] in clock.now }, timeZone: { .gmt })
        #expect(await other.engine.sync() == .synced)
        #expect(try await other.day(day).totals == local.totals)
        #expect(try await other.latestWeight(onOrBefore: day) == 72.5)
        let latest = try #require(try await other.latestWeight())
        #expect(latest.value == 72.5 && latest.source == .manual)
    }

    @Test func aConflictingOfflineEditEndsAtTheServerStateWithANotice() async throws {
        let entry = try await diary.log(bread, .base(100), meal: .lunch, date: day)
        #expect(await engine.sync() == .synced)
        let phone = Diary(engine: try device(server, clock: clock), now: { [clock] in clock.now }, timeZone: { .gmt })
        #expect(await phone.engine.sync() == .synced)

        // Both edit offline; the phone reconnects first.
        try await phone.edit(entry, meal: .lunch, portion: .base(200), food: bread)
        #expect(await phone.engine.sync() == .synced)
        await server.setOffline(true)
        try await diary.delete(entry)
        try await diary.addWater(ml: 300, date: day)
        await server.setOffline(false)

        #expect(await engine.sync() == .synced)
        #expect(try await engine.pendingCount() == 0)
        // Delete wins only on the version it saw; the newer edit stays and the user is told.
        #expect(try await diary.day(day).entries.map(\.payload.amount) == [200])
        let notices = try await diary.notices()
        #expect(notices.map(\.kind) == [.conflict] && notices.first?.entity == DiaryEntryEntity.key)
        try await diary.dismiss(try #require(notices.first))
        #expect(try await diary.notices().isEmpty)
        #expect(await serverRows(DiaryEntryEntity.self) == (try await localRows(DiaryEntryEntity.self)))
        #expect(await serverRows(WaterEntryEntity.self) == (try await localRows(WaterEntryEntity.self)))
    }

    @Test func recentsAndFavouritesWorkOfflineFromTheStore() async throws {
        await server.setOffline(true)
        try await diary.log(bread, .serving(.slice, count: 1), meal: .breakfast, date: day)
        try await diary.quickAdd(name: nil, nutrients: DiaryNutrients(energyKcal: 50), meal: .snack, date: day)
        try await diary.log(bread, .base(80), meal: .lunch, date: DiaryMath.addDays(day, 1))

        let recents = try await diary.recents()
        #expect(recents.map(\.ref) == ["B100"])
        #expect(recents.first?.nutrients.energyKcal == 250)
        #expect(try await diary.localFood(source: .bls, ref: "B100")?.nutrients.protein == 8)

        #expect(try await diary.toggleFavourite(bread))
        #expect(try await diary.favourites().map(\.payload.foodRef) == ["B100"])
        #expect(try await !diary.toggleFavourite(bread))
        #expect(try await diary.favourites().isEmpty)
    }

    @Test func anEditWithoutTheFoodScalesAServingByItsLoggedGrams() async throws {
        let entry = try await diary.log(bread, .serving(.slice, count: 1), meal: .breakfast, date: day)
        try await diary.edit(entry, meal: .breakfast, portion: .serving(.slice, count: 3), food: nil)
        let edited = try #require(try await diary.day(day).entries.first?.payload)
        #expect(edited.amount == 120 && edited.servingCount == 3 && edited.nutrients.energyKcal == 300)
    }

    @Test func aFavouriteCatalogFoodIsLoggableOfflineWithItsServings() async throws {
        let cache = FoodCache(file: FileManager.default.temporaryDirectory.appending(path: "foods-\(UUID()).json"))
        let diary = Diary(engine: engine, foods: cache, now: { [clock] in clock.now }, timeZone: { .gmt })
        await server.setOffline(true)
        try await diary.toggleFavourite(bread)
        // A new launch reads the same file; no entry of the food exists.
        let relaunched = Diary(engine: engine, foods: FoodCache(file: await cache.fileURL), timeZone: { .gmt })
        let food = try #require(try await relaunched.localFood(source: .bls, ref: "B100"))
        #expect(food.servings == bread.servings)
        try await relaunched.log(food, .serving(.slice, count: 2), meal: .snack, date: day)
        #expect(try await relaunched.day(day).totals.energyKcal == 200)
    }

    /// The latest weight is the newest by measurement time, not by when it was stored; a deleted one doesn't count,
    /// and an Apple Health weight keeps its source, also on another device.
    @Test func theLatestWeightIsTheNewestMeasurementThatIsNotDeleted() async throws {
        func weight(_ kg: Double, hours: Double, _ source: BodyMetricSource) async throws -> UUID {
            try await engine.create(
                BodyMetricEntity.self,
                BodyMetricData(
                    kind: .weight, value: kg, measuredAt: clock.now.addingTimeInterval(hours * 3600),
                    timeZone: "Europe/Berlin", source: source,
                    externalId: source == .healthkit ? UUID().uuidString.lowercased() : nil))
        }
        _ = try await weight(74.2, hours: 2, .healthkit)
        _ = try await weight(73.1, hours: 1, .manual)
        let newest = try await weight(75.0, hours: 3, .manual)
        try await engine.delete(BodyMetricEntity.self, id: newest)

        let latest = try #require(try await diary.latestWeight())
        #expect(latest.value == 74.2 && latest.source == .healthkit)
        #expect(await engine.sync() == .synced)
        let other = Diary(engine: try device(server, clock: clock), now: { [clock] in clock.now }, timeZone: { .gmt })
        #expect(await other.engine.sync() == .synced)
        let pulled = try #require(try await other.latestWeight())
        #expect(pulled.value == 74.2 && pulled.source == .healthkit)
    }

    @Test func refusesValuesTheAPIWouldRejectBeforeQueueingThem() async throws {
        await #expect(throws: DiaryError.invalidAmount) {
            try await diary.log(bread, .base(10_001), meal: .lunch, date: day)
        }
        await #expect(throws: DiaryError.invalidAmount) {
            try await diary.log(bread, .serving(.slice, count: 101), meal: .lunch, date: day)
        }
        await #expect(throws: DiaryError.invalidAmount) { try await diary.addWater(ml: 5001, date: day) }
        await #expect(throws: DiaryError.invalidAmount) { try await diary.logWeight(kg: 19) }
        let brand = String(repeating: "x", count: 101)
        await #expect(throws: DiaryError.invalidAmount) {
            try await diary.saveCustomFood(
                nil,
                CustomFoodData(name: "Bar", brand: brand, basis: .g, nutrients: DiaryNutrients(), origin: .manual))
        }
        let entry = try await diary.log(bread, .base(100), meal: .lunch, date: day)
        await #expect(throws: DiaryError.invalidAmount) {
            try await diary.edit(entry, meal: .lunch, portion: .base(20_000), food: bread)
        }
        #expect(try await engine.pendingCount() == 1)
    }

    @Test func closingTheFoodCacheDeletesItsFileAndDropsLateWrites() async throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "foods-\(UUID()).json")
        let cache = FoodCache(file: file)
        await cache.remember(bread)
        #expect(FileManager.default.fileExists(atPath: file.path))
        await cache.close()
        #expect(!FileManager.default.fileExists(atPath: file.path))
        // A food request still in flight at sign-out.
        await cache.remember(bread)
        #expect(!FileManager.default.fileExists(atPath: file.path))
        #expect(await cache.food(bread.id) == nil)
        #expect(await FoodCache(file: file).food(bread.id) == nil)
    }

    @Test func textLimitsCountUTF16CodeUnitsLikeTheAPI() {
        #expect(DiaryLimits.isText(String(repeating: "😀", count: 50), max: DiaryLimits.brandLength))
        #expect(!DiaryLimits.isText(String(repeating: "😀", count: 51), max: DiaryLimits.brandLength))
        let food = CustomFoodData(
            name: "Bar", brand: String(repeating: "😀", count: 51), basis: .g, nutrients: DiaryNutrients(),
            origin: .manual)
        #expect(!DiaryLimits.isValid(food))
    }
}
