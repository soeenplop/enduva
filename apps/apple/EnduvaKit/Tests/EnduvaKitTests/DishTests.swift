import Foundation
import Testing

@testable import EnduvaKit

private func ingredient(_ name: String, _ amount: Double, _ nutrients: DiaryNutrients) -> DishIngredient {
    DishIngredient(name: name, amount: amount, amountUnit: .g, nutrients: nutrients)
}

/// The dish arithmetic, the same cases as the domain's (`packages/domain/test/nutrition-dish.test.ts`).
@Suite struct DishMathTests {
    let chili = RecipeData(
        name: "Chili",
        ingredients: [
            ingredient("Beef", 500, DiaryNutrients(energyKcal: 1250, protein: 100, fat: 90)),
            ingredient("Beans", 400, DiaryNutrients(energyKcal: 360, protein: 24)),
            ingredient("Tomatoes", 100, DiaryNutrients(energyKcal: 40.005)),
        ],
        servings: 4, totalGrams: 1600)

    @Test func sumsTheIngredientsAndDividesIntoServings() {
        let total = DishMath.nutrients(chili)
        #expect(total.energyKcal == 1650.01 && total.protein == 124 && total.fat == 90 && total.salt == nil)
        let serving = DishMath.perServing(chili)
        #expect(serving?.energyKcal == 412.5 && serving?.protein == 31)
        var noServings = chili
        noServings.servings = nil
        #expect(DishMath.perServing(noServings) == nil)
    }

    @Test func weighsTheCookedBatchElseTheRawIngredients() {
        #expect(DishMath.weightGrams(chili) == 1600)
        var raw = chili
        raw.totalGrams = nil
        #expect(DishMath.weightGrams(raw) == 1000)
    }

    @Test func turnsAPortionIntoAShareOrRefusesIt() {
        #expect(DishMath.fraction(chili, .fraction(0.75)) == 0.75)
        #expect(DishMath.fraction(chili, .servings(1)) == 0.25)
        #expect(DishMath.fraction(chili, .grams(400)) == 0.25)
        #expect(DishMath.fraction(chili, .servings(4.0 / 3)) == 0.3333)
        #expect(DishMath.fraction(chili, .fraction(0)) == nil)
        #expect(DishMath.fraction(chili, .fraction(1.2)) == nil)
        #expect(DishMath.fraction(chili, .grams(2000)) == nil)
        #expect(DishMath.fraction(chili, .grams(.nan)) == nil)
        var noServings = chili
        noServings.servings = nil
        #expect(DishMath.fraction(noServings, .servings(1)) == nil)
    }

    @Test func computesThePortionsSnapshotGramsAndServings() {
        let amount = DishMath.amount(chili, fraction: 0.25)
        #expect(amount.grams == 400 && amount.servings == 1)
        #expect(amount.nutrients.energyKcal == 412.5 && amount.nutrients.fat == 22.5 && amount.nutrients.salt == nil)
    }

    @Test func theRemainderIsClampedAndARoundingCrumbCountsAsEaten() {
        #expect(DishMath.remaining([]) == 1)
        #expect(DishMath.remaining([0.25, 0.5]) == 0.25)
        #expect(DishMath.remaining([0.75, 0.75]) == 0)
        let crumb = DishMath.remaining([0.3333, 0.3333, 0.3333])
        #expect(crumb == 0.0001 && DishMath.hasLeftover(crumb))
        #expect(!DishMath.hasLeftover(0))
    }

    @Test func logsExactlyTheRestWithinRoundingAndRefusesMore() {
        #expect(DishMath.shareToLog(0.3333, remaining: 0.3334) == 0.3334)
        #expect(DishMath.shareToLog(0.3334, remaining: 0.3333) == 0.3333)
        #expect(DishMath.shareToLog(0.25, remaining: 0.5) == 0.25)
        #expect(DishMath.shareToLog(0.254, remaining: 0.25) == nil)
        #expect(DishMath.shareToLog(0.005, remaining: 0.005) == 0.005)
        #expect(DishMath.shareToLog(0.1, remaining: 0) == nil)
    }

    @Test func scalesAnIngredientsSnapshotWithItsAmount() throws {
        let beef = try #require(DishMath.scaled(chili.ingredients[0], amount: 250))
        #expect(beef.amount == 250 && beef.nutrients.energyKcal == 625 && beef.nutrients.protein == 50)
        #expect(DishMath.scaled(beef, amount: 0) == nil)
    }

    @Test func dishesAreHealthDataAndRecipesAreNot() {
        func mutation(_ key: String) -> SyncMutation {
            SyncMutation(
                mutationId: UUID(), entity: key, entityId: UUID(), op: .upsert, baseVersion: nil, payload: nil,
                clientTime: .now)
        }
        #expect(HealthDataSendGate.carriesHealthData([mutation(DishEntity.key)]))
        #expect(!HealthDataSendGate.carriesHealthData([mutation(RecipeEntity.key)]))
    }
}

/// Recipes, dishes and their portions offline: computed on the device, queued, and the same on the server after a sync.
@Suite struct DishOfflineTests {
    let clock = TestClock()
    let server = FakeSyncServer()
    let engine: SyncEngine
    let diary: Diary
    let day = "2027-01-15"
    let soup = RecipeData(
        name: "Lentil soup",
        ingredients: [
            ingredient("Lentils", 300, DiaryNutrients(energyKcal: 1000, protein: 70)),
            ingredient("Carrots", 200, DiaryNutrients(energyKcal: 80, protein: 2)),
        ],
        servings: 4, totalGrams: nil)

    init() throws {
        engine = try device(server, clock: clock)
        diary = Diary(engine: engine, now: { [clock] in clock.now }, timeZone: { .gmt })
    }

    @Test func correctsOneShareOfAFullyLoggedBatch() async throws {
        let recipe = try await diary.saveRecipe(nil, soup)
        let id = try await diary.cook(recipe, cookedOn: day, servings: nil, totalGrams: nil)
        let first = try await diary.logPortion(id, .fraction(0.25), meal: .lunch, date: day)
        let second = try await diary.logRest(id, meal: .dinner, date: day)
        let dish = try #require(try await diary.dish(id))
        let entry = try #require(try await engine.item(DiaryEntryEntity.self, id: first))
        let changed = [ingredient("Carrots", 400, DiaryNutrients(energyKcal: 160))]
        try await diary.correctIngredients(changed, dish: dish, entry: entry, meal: .snack)
        let updated = try #require(try await engine.item(DiaryEntryEntity.self, id: first)?.payload)
        #expect(updated.meal == .snack && updated.dishFraction == 0.25 && updated.nutrients.energyKcal == 40)
        #expect(try await diary.dish(id)?.item.payload.ingredients == changed)
        #expect(try await diary.remaining(id) == 0)
        #expect(try await engine.item(DiaryEntryEntity.self, id: second)?.payload.nutrients.energyKcal == 810)
    }

    @Test func cooksLogsPortionsAndTheRestOfflineAndTheServerMatches() async throws {
        await server.setOffline(true)
        let recipeId = try await diary.saveRecipe(nil, soup)
        let dishId = try await diary.cook(recipeId, cookedOn: day, servings: nil, totalGrams: 1000)

        let lunch = try await diary.logPortion(dishId, .servings(1), meal: .lunch, date: day)
        try await diary.logPortion(dishId, .grams(250), meal: .dinner, date: day)
        #expect(try await diary.remaining(dishId) == 0.5)
        await #expect(throws: DiaryError.exceedsRemainder) {
            try await diary.logPortion(dishId, .fraction(0.75), meal: .snack, date: day)
        }

        let entry = try #require(try await diary.day(day).entries(of: .lunch).first?.payload)
        #expect(entry.dishId == dishId.wire && entry.dishFraction == 0.25)
        #expect(entry.name == "Lentil soup" && entry.nutrients.energyKcal == 270)
        #expect(entry.amount == 250 && entry.servingUnit == .portion && entry.servingCount == 1)
        #expect(entry.foodSource == nil)

        // The leftovers, the next day; deleting a portion gives its share back.
        #expect(try await diary.leftovers().map(\.id) == [dishId])
        try await diary.delete(lunch)
        #expect(try await diary.remaining(dishId) == 0.75)
        let rest = try await diary.logRest(dishId, meal: .lunch, date: DiaryMath.addDays(day, 1))
        #expect(try await diary.remaining(dishId) == 0)
        #expect(try await diary.leftovers().isEmpty)
        let restEntry = try #require(try await engine.item(DiaryEntryEntity.self, id: rest)?.payload)
        #expect(restEntry.dishFraction == 0.75 && restEntry.nutrients.energyKcal == 810)

        await server.setOffline(false)
        #expect(await engine.sync() == .synced)
        #expect(try await engine.pendingCount() == 0)
        let other = Diary(engine: try device(server, clock: clock), now: { [clock] in clock.now }, timeZone: { .gmt })
        #expect(await other.engine.sync() == .synced)
        #expect(try await other.recipes().map(\.payload) == [soup])
        #expect(try await other.remaining(dishId) == 0)
    }

    @Test func adjustedDishesUpdateTheirRecipeOrBecomeANewOne() async throws {
        let recipeId = try await diary.saveRecipe(nil, soup)
        let dishId = try await diary.cook(recipeId, cookedOn: day, servings: 3, totalGrams: nil)
        var dish = try #require(try await diary.dish(dishId)).item.payload
        #expect(dish.recipeId == recipeId.wire && dish.servings == 3 && dish.ingredients == soup.ingredients)

        dish.ingredients[0] = try #require(DishMath.scaled(dish.ingredients[0], amount: 150))
        try await diary.saveDish(dishId, dish)
        try await diary.updateRecipe(fromDish: dishId)
        let updated = try #require(try await diary.recipe(recipeId)).payload
        #expect(updated.name == soup.name && updated.servings == 3 && updated.ingredients[0].amount == 150)

        let copy = try await diary.saveDishAsNewRecipe(dishId, name: "Light lentil soup")
        #expect(try await diary.recipes().map(\.payload.name) == ["Lentil soup", "Light lentil soup"])
        #expect(try await diary.dish(dishId)?.item.payload.recipeId == copy.wire)

        // Finished: off the leftovers, and nothing more can be logged.
        try await diary.finishDish(dishId)
        #expect(try await diary.leftovers().isEmpty)
        await #expect(throws: DiaryError.exceedsRemainder) {
            try await diary.logRest(dishId, meal: .dinner, date: day)
        }
    }

    @Test func refusesRecipesOutsideTheAPIsBounds() async throws {
        var empty = soup
        empty.ingredients = []
        await #expect(throws: DiaryError.invalidAmount) { try await diary.saveRecipe(nil, empty) }
        var huge = soup
        huge.servings = 101
        await #expect(throws: DiaryError.invalidAmount) { try await diary.saveRecipe(nil, huge) }
        // A batch one diary entry can't hold in full.
        var rich = soup
        rich.ingredients = [
            ingredient("Butter", 5000, DiaryNutrients(energyKcal: 70_000)),
            ingredient("Sugar", 5000, DiaryNutrients(energyKcal: 70_000)),
        ]
        await #expect(throws: DiaryError.invalidAmount) { try await diary.saveRecipe(nil, rich) }
    }
}
