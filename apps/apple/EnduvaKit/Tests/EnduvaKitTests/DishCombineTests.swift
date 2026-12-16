import Foundation
import Testing

@testable import EnduvaKit

private func food(
    _ name: String?, _ amount: Double?, kcal: Double, meal: DiaryMeal = .breakfast, date: String = "2027-01-15"
) -> DiaryEntryData {
    DiaryEntryData(
        date: date, meal: meal, foodSource: name == nil ? nil : .bls, foodRef: name == nil ? nil : "B\(kcal)",
        name: name, amount: amount, amountUnit: amount == nil ? nil : .g,
        nutrients: DiaryNutrients(energyKcal: kcal, protein: kcal / 10), source: .manual)
}

/// The combine rules, the same cases as the domain's (`packages/domain/test/nutrition-combine.test.ts`).
@Suite struct DishCombineRulesTests {
    @Test func turnsEntriesIntoIngredientsAndRefusesWhatCantBeOne() throws {
        let oats = food(" Haferflocken ", 60, kcal: 222.6)
        var milk = food("Milch", 200, kcal: 128)
        milk.amountUnit = .ml
        let ingredients = try #require(DishCombine.ingredients([oats, milk]))
        #expect(ingredients.map(\.name) == ["Haferflocken", "Milch"])
        #expect(ingredients.map(\.amountUnit) == [.g, .ml] && ingredients[0].foodSource == .bls)
        #expect(ingredients[1].nutrients == milk.nutrients)

        var portion = food(nil, 300, kcal: 500)
        portion.dishId = UUID().wire
        portion.dishFraction = 0.5
        #expect(!DishCombine.isCombinable(portion))
        #expect(!DishCombine.isCombinable(food(nil, nil, kcal: 800)))
        #expect(!DishCombine.isCombinable(food("  ", 50, kcal: 80)))
        #expect(!DishCombine.isCombinable(food(" \n\t", 50, kcal: 80)))
        #expect(DishCombine.ingredients([food("Banane\n", 120, kcal: 107), oats])?.first?.name == "Banane")
        #expect(DishCombine.ingredients([oats]) == nil)
        #expect(DishCombine.ingredients([oats, food("Snack", nil, kcal: 100)]) == nil)
        #expect(DishCombine.ingredients(Array(repeating: oats, count: 51)) == nil)
        #expect(DishCombine.ingredients(Array(repeating: oats, count: 50))?.count == 50)
    }

    @Test func fallsBackToTheFirstTwoDistinctNames() {
        #expect(DishCombine.fallbackTitle(["Haferflocken", "Milch"]) == "Haferflocken & Milch")
        #expect(
            DishCombine.fallbackTitle(["Haferflocken", "haferflocken ", "Milch", "Banane", "Honig"])
                == "Haferflocken & Milch +2")
        #expect(DishCombine.fallbackTitle(["Haferflocken", "Haferflocken"]) == "Haferflocken")
        #expect(DishCombine.fallbackTitle([]).isEmpty)
        #expect(DishCombine.fallbackTitle(["Haferflocken\n", "\n", "Milch"]) == "Haferflocken & Milch")
        let long = DishCombine.fallbackTitle([String(repeating: "a", count: 150), String(repeating: "b", count: 150)])
        #expect(long.count == 200 && long.hasSuffix("…"))
    }
}

/// Combining offline: one local write, the day's totals unchanged, and the server the same after a sync.
@Suite struct DishCombineOfflineTests {
    let clock = TestClock()
    let server = FakeSyncServer()
    let engine: SyncEngine
    let diary: Diary
    let day = "2027-01-15"

    init() throws {
        engine = try device(server, clock: clock)
        diary = Diary(engine: engine, now: { [clock] in clock.now }, timeZone: { .gmt })
    }

    private func log(_ entry: DiaryEntryData) async throws -> SyncItem<DiaryEntryData> {
        let id = try await engine.create(DiaryEntryEntity.self, entry)
        return try #require(try await engine.item(DiaryEntryEntity.self, id: id))
    }

    @Test func replacesTheEntriesWithOneEntryOfTheDishAndKeepsTheTotals() async throws {
        await server.setOffline(true)
        let oats = try await log(food("Haferflocken", 60, kcal: 222.6))
        let milk = try await log(food("Milch", 200, kcal: 128))
        let banana = try await log(food("Banane", 120, kcal: 106.8, meal: .snack))
        let coffee = try await log(food("Kaffee", 250, kcal: 5, meal: .lunch))
        let before = try await diary.day(day).totals

        let dishId = try await diary.combine([oats, milk, banana], name: " Porridge ", meal: .breakfast)
        let after = try await diary.day(day)
        #expect(after.totals == before)
        #expect(after.entries.count == 2 && after.entries.contains { $0.id == coffee.id })
        let entry = try #require(after.entries(of: .breakfast).first?.payload)
        #expect(entry.dishId == dishId.wire && entry.dishFraction == 1 && entry.name == "Porridge")
        #expect(entry.amount == 380 && entry.nutrients.energyKcal == 457.4)
        let dish = try #require(try await diary.dish(dishId))
        #expect(dish.item.payload.ingredients.map(\.name) == ["Haferflocken", "Milch", "Banane"])
        #expect(dish.item.payload.cookedOn == day && dish.remaining == 0 && !dish.hasLeftover)
        #expect(try await diary.leftovers().isEmpty)

        await server.setOffline(false)
        #expect(await engine.sync() == .synced)
        #expect(try await engine.pendingCount() == 0)
        let other = Diary(engine: try device(server, clock: clock), now: { [clock] in clock.now }, timeZone: { .gmt })
        #expect(await other.engine.sync() == .synced)
        #expect(try await other.day(day).totals == before)
        #expect(try await other.remaining(dishId) == 0)
    }

    @Test func refusesChangedMixedDayOrNonCombinableEntriesAndChangesNothing() async throws {
        let oats = try await log(food("Haferflocken", 60, kcal: 222.6))
        let milk = try await log(food("Milch", 200, kcal: 128))
        try await diary.edit(milk.id, meal: .lunch, portion: nil, food: nil)
        await #expect(throws: DiaryError.notFound) {
            try await diary.combine([oats, milk], name: "Bowl", meal: .lunch)
        }

        let fresh = try #require(try await engine.item(DiaryEntryEntity.self, id: milk.id))
        let tomorrow = try await log(food("Banane", 120, kcal: 106.8, date: DiaryMath.addDays(day, 1)))
        await #expect(throws: DiaryError.invalidAmount) {
            try await diary.combine([oats, tomorrow], name: "Bowl", meal: .lunch)
        }
        let quickAdd = try await log(food(nil, nil, kcal: 300))
        await #expect(throws: DiaryError.invalidAmount) {
            try await diary.combine([oats, quickAdd], name: "Bowl", meal: .lunch)
        }
        await #expect(throws: DiaryError.invalidAmount) {
            try await diary.combine([oats, fresh], name: "  ", meal: .lunch)
        }
        await #expect(throws: DiaryError.invalidAmount) {
            try await diary.combine([oats, oats], name: "Bowl", meal: .lunch)
        }
        #expect(try await diary.day(day).entries.count == 3)
        #expect(try await engine.items(DishEntity.self).isEmpty)
    }
}
