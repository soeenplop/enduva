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

    @Test func defaultPortionUsesLastLoggedThenPortionThen100() {
        let granola = LoggableFood(
            source: .off, ref: "4008400404127", name: "Granola", brand: nil, basis: .g, nutrients: oats,
            servings: [.init(unit: .portion, grams: 30), .init(unit: .package, grams: 500)])
        let packageOnly = LoggableFood(
            source: .off, ref: "P1", name: "Chips", brand: nil, basis: .g, nutrients: oats,
            servings: [.init(unit: .package, grams: 200)])
        let noServings = LoggableFood(
            source: .off, ref: "N1", name: "Crispbread", brand: nil, basis: .g, nutrients: oats, servings: [])
        let drink = LoggableFood(
            source: .off, ref: "D1", name: "Oat milk", brand: nil, basis: .ml, nutrients: oats,
            servings: [.init(unit: .package, grams: 1000)])

        // Never logged: prefers portion, else 100 g/ml (never 1 package).
        #expect(Portion.default(for: granola, lastLogged: nil) == .serving(.portion, count: 1))
        #expect(Portion.default(for: packageOnly, lastLogged: nil) == .base(100))
        #expect(Portion.default(for: noServings, lastLogged: nil) == .base(100))
        #expect(Portion.default(for: drink, lastLogged: nil) == .base(100))

        // Last logged serving that still exists on the food.
        let halfPack = DiaryEntryData(
            date: "2027-01-15", meal: .snack, foodSource: .off, foodRef: granola.ref, name: granola.name, amount: 250,
            amountUnit: .g, servingUnit: .package, servingCount: 0.5, nutrients: oats, source: .barcode)
        #expect(Portion.default(for: granola, lastLogged: halfPack) == .serving(.package, count: 0.5))

        // Last logged base amount.
        let baseLogged = DiaryEntryData(
            date: "2027-01-15", meal: .lunch, foodSource: .off, foodRef: granola.ref, name: granola.name, amount: 75,
            amountUnit: .g, nutrients: oats, source: .manual)
        #expect(Portion.default(for: granola, lastLogged: baseLogged) == .base(75))

        // Last logged serving removed from the food falls back to its logged base amount.
        let removedServing = DiaryEntryData(
            date: "2027-01-15", meal: .breakfast, foodSource: .off, foodRef: granola.ref, name: granola.name,
            amount: 80, amountUnit: .g, servingUnit: .slice, servingCount: 2, nutrients: oats, source: .manual)
        #expect(Portion.default(for: granola, lastLogged: removedServing) == .base(80))
    }

    @Test func parsesDecimalsAndFractionsAndRejectsInvalidQuantities() {
        let valid: [(String, Double)] = [
            ("1", 1), (" 2.5 ", 2.5), ("0.25", 0.25), ("0,5", 0.5), ("1,25", 1.25),
            ("1/4", 0.25), ("1/2", 0.5), ("3/4", 0.75), ("1/3", 1.0 / 3.0), ("2/3", 2.0 / 3.0),
            ("1 1/2", 1.5), ("1⁄2", 0.5), ("1¼", 1.25), ("1 ½", 1.5),
            ("¼", 0.25), ("½", 0.5), ("¾", 0.75), ("⅓", 1.0 / 3.0), ("⅔", 2.0 / 3.0), ("⅛", 0.125),
        ]
        for (input, expected) in valid {
            let parsed = DiaryMath.parseQuantity(input, locale: Locale(identifier: "en_US"))
            #expect(parsed != nil && abs((parsed ?? 0) - expected) < 0.0001, "input: \(input)")
        }
        for invalid in ["", "   ", "0", "0.0", "-1", "-1/2", "1/0", "0/2", "1/2/3", "1/2 abc", "1.2.3", "NaN", "abc"] {
            #expect(DiaryMath.parseQuantity(invalid, locale: Locale(identifier: "en_US")) == nil, "input: \(invalid)")
        }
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

    @Test func anEntryShowsItsCachedFoodElseItsStoredNameOffline() async throws {
        let skyr = LoggableFood(
            source: .off, ref: "3329770077003", name: "Skyr nature", brand: "Yoplait", basis: .g,
            nutrients: DiaryNutrients(energyKcal: 57), servings: [],
            imageUrl: "https://tiles.enduva.de/images/products/332/977/007/7003/front_fr.4.200.jpg", quantity: "800 g")
        await server.setOffline(true)
        let id = try await diary.log(skyr, .base(150), meal: .breakfast, date: day)
        let entry = try #require(try await diary.day(day).entries.first { $0.id == id })
        // Another session whose cache never read the food: the stored name, no photo, so the row shows the
        // illustration.
        let cache = FoodCache(file: nil)
        let diary = Diary(engine: engine, foods: cache, now: { [clock] in clock.now }, timeZone: { .gmt })
        let logged = try #require(await diary.entryFood(entry.payload))
        #expect(logged.name == "Skyr nature" && logged.imageUrl == nil && logged.brand == nil)

        await cache.remember(skyr)
        let cached = try #require(await diary.entryFood(entry.payload))
        #expect(cached.imageUrl == skyr.imageUrl && cached.brand == "Yoplait" && cached.quantity == "800 g")

        let quickAdd = try await diary.quickAdd(
            name: "Snack", nutrients: DiaryNutrients(energyKcal: 50), meal: .snack, date: day)
        let quickEntry = try #require(try await diary.day(day).entries.first { $0.id == quickAdd })
        #expect(await diary.entryFood(quickEntry.payload) == nil)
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

    @Test func lastLoggedEntryReturnsNewestLiveEntryOffline() async throws {
        await server.setOffline(true)
        #expect(try await diary.lastLoggedEntry(source: .bls, ref: bread.ref) == nil)
        try await diary.quickAdd(name: "Snack", nutrients: DiaryNutrients(energyKcal: 120), meal: .snack, date: day)
        #expect(try await diary.lastLoggedEntry(source: .bls, ref: bread.ref) == nil)

        try await diary.log(bread, .base(60), meal: .breakfast, date: DiaryMath.addDays(day, -2))
        try await diary.log(bread, .serving(.slice, count: 2), meal: .lunch, date: day)
        let deleted = try await diary.log(bread, .base(200), meal: .dinner, date: DiaryMath.addDays(day, 1))
        try await diary.delete(deleted)

        let latest = try #require(try await diary.lastLoggedEntry(source: .bls, ref: bread.ref))
        #expect(latest.servingUnit == .slice && latest.servingCount == 2 && latest.amount == 80)

        // Newer entry on the same day wins by UUIDv7 ordering.
        try await diary.log(bread, .serving(.slice, count: 0.5), meal: .snack, date: day)
        let sameDayLatest = try #require(try await diary.lastLoggedEntry(source: .bls, ref: bread.ref))
        #expect(sameDayLatest.servingCount == 0.5 && sameDayLatest.amount == 20)

        // Custom foods match regardless of UUID casing.
        let customId = try await diary.saveCustomFood(
            nil, CustomFoodData(name: "Shake", basis: .ml, nutrients: DiaryNutrients(energyKcal: 80), origin: .manual))
        let custom = LoggableFood(custom: customId, try #require(try await diary.customFoods().first).payload)
        try await diary.log(custom, .base(300), meal: .snack, date: day)
        let customLast = try #require(try await diary.lastLoggedEntry(source: .custom, ref: customId.uuidString))
        #expect(customLast.amount == 300)
    }
}
