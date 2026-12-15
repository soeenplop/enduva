import Foundation
import Synchronization
import Testing

@testable import EnduvaKit

/// Recognised dishes (#612) logged as a dish, its recipe and the entry of the share eaten, each once.
@Suite struct RecognizedDishTests {
    let entry = DiaryEntryData(
        date: "2026-12-08", meal: .dinner, name: "Salad", amount: 100, amountUnit: .g,
        nutrients: DiaryNutrients(energyKcal: 40), source: .ai_text)

    @Test func logsARecognisedDishOnceWithItsShareAndRecipe() async throws {
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: UUID(), transport: FakeSyncServer())
        let diary = Diary(engine: engine)
        let ingredients = [
            DishIngredient(name: "Spaghetti", amount: 300, amountUnit: .g, nutrients: DiaryNutrients(energyKcal: 474)),
            DishIngredient(name: "Hack", amount: 150, amountUnit: .g, nutrients: DiaryNutrients(energyKcal: 375)),
        ]
        let dish = RecognizedDish(
            dishId: "d1", name: "Spaghetti Bolognese", fraction: 0.5, recipe: true, ingredients: ingredients)
        let target = RecognitionTarget(meal: .dinner, date: "2026-12-08", source: .ai_text)
        for _ in 0..<2 {
            try await diary.logRecognized(
                recognitionId: "r1", refined: false, [RecognizedEntry(itemId: "3", entry: entry)], dishes: [dish],
                target: target)
        }
        let entries = try await diary.day("2026-12-08").entries
        #expect(entries.count == 2)
        let eaten = try #require(entries.first { $0.payload.dishId != nil })
        #expect(eaten.payload.dishFraction == 0.5 && eaten.payload.source == .ai_text)
        #expect(eaten.payload.nutrients.energyKcal == 424.5 && eaten.payload.amount == 225)
        let leftovers = try await diary.leftovers()
        #expect(leftovers.map(\.remaining) == [0.5])
        let recipes = try await diary.recipes()
        #expect(recipes.map(\.payload.name) == ["Spaghetti Bolognese"])
        #expect(leftovers.first?.item.payload.recipeId == recipes.first?.id.wire)
    }

    @Test func keepsADishWrittenBeforeAsItIsWithoutAddingARecipe() async throws {
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: UUID(), transport: FakeSyncServer())
        let diary = Diary(engine: engine)
        let ingredients = [
            DishIngredient(name: "Reis", amount: 200, amountUnit: .g, nutrients: DiaryNutrients(energyKcal: 260))
        ]
        let target = RecognitionTarget(meal: .lunch, date: "2026-12-08", source: .ai_photo)
        let first = RecognizedDish(dishId: "d1", name: "Curry", fraction: 0.5, recipe: false, ingredients: ingredients)
        try await diary.logRecognized(recognitionId: "r1", refined: false, [], dishes: [first], target: target)
        // Confirmed again with another share and a recipe: the dish and its entry stay, no unlinked recipe appears.
        let again = RecognizedDish(dishId: "d1", name: "Curry", fraction: 1, recipe: true, ingredients: ingredients)
        try await diary.logRecognized(recognitionId: "r1", refined: false, [], dishes: [again], target: target)
        let entries = try await diary.day("2026-12-08").entries
        #expect(entries.map(\.payload.dishFraction) == [0.5])
        #expect(try await diary.recipes().isEmpty)
    }

    @Test func writesADishWithItsRecipeAndEntryAllOrNothing() async throws {
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: UUID(), transport: FakeSyncServer())
        let diary = Diary(engine: engine)
        let ingredients = [
            DishIngredient(name: "Reis", amount: 200, amountUnit: .g, nutrients: DiaryNutrients(energyKcal: 260))
        ]
        let target = RecognitionTarget(meal: .lunch, date: "2026-12-08", source: .ai_text)
        let dish = { (id: String, recipe: Bool) in
            RecognizedDish(dishId: id, name: "Curry", fraction: 1, recipe: recipe, ingredients: ingredients)
        }
        // The confirm stops after its first local save: the first dish is written with its recipe and entry, nothing
        // of the second, not even its recipe.
        let saves = Mutex(0)
        await engine.setFaultBeforeSave {
            if saves.withLock({ count in
                count += 1
                return count > 1
            }) {
                throw InjectedFault()
            }
        }
        await #expect(throws: InjectedFault.self) {
            try await diary.logRecognized(
                recognitionId: "r1", refined: false, [], dishes: [dish("d1", true), dish("d2", true)], target: target)
        }
        await engine.setFaultBeforeSave(nil)
        // Confirmed again without recipes: the first dish stays as it is, the second comes without one. Every recipe
        // belongs to a dish.
        try await diary.logRecognized(
            recognitionId: "r1", refined: false, [], dishes: [dish("d1", false), dish("d2", false)], target: target)
        let dishId = { (id: String) in
            Diary.recognizedEntryId(account: engine.account, recognitionId: "r1", refined: false, itemId: "dish:\(id)")
        }
        let first = try #require(try await diary.dish(dishId("d1")))
        let second = try #require(try await diary.dish(dishId("d2")))
        #expect(try await diary.recipes().map(\.id.wire) == [first.item.payload.recipeId])
        #expect(second.item.payload.recipeId == nil)
        #expect(try await diary.day("2026-12-08").entries.count == 2)
    }
}

/// Recognised dishes (#612) grouped for the review.
@Suite struct RecognitionDishGroupTests {
    @Test func groupsTheDishItemsInOrderAndLeavesTheRestLoose() {
        let item = { (id: String) in
            AiRecognitionItem(
                id: id, name: id, searchTerm: id, grams: 100, confidence: .high, nutrients: .init(energyKcal: 100),
                matches: [.init(source: .ai_estimate, name: id, basis: .g, energyKcal: 100)])
        }
        let recognition = AiRecognition(
            id: "r1", status: .ready, source: .ai_text, items: [item("a"), item("b"), item("c")],
            dishes: [.init(id: "d1", name: "Chili", eatenFraction: nil, itemIds: ["b", "a"])], questions: [],
            answers: [], refined: false, answerable: false, createdAt: Date())
        let groups = RecognitionDraft.groups(recognition)
        #expect(groups.dishes.map { $0.items.map(\.id) } == [["b", "a"]])
        #expect(groups.loose.map(\.id) == ["c"])
        #expect(RecognitionDraft.defaultChoice(recognition.dishes![0]) == .init(share: 1))
        let ingredient = RecognitionDraft.ingredient(item("a"), .init(pick: .estimate, grams: 250), food: nil)
        #expect(ingredient?.amount == 250 && ingredient?.nutrients.energyKcal == 250 && ingredient?.foodSource == nil)
    }
}

/// A recognition's items as the ingredients of a recipe or dish being edited (#649).
@Suite struct RecognitionIngredientTests {
    @Test func keepsEveryIncludedItemInOrderDishItemsToo() {
        let item = { (id: String) in
            AiRecognitionItem(
                id: id, name: id, searchTerm: id, grams: 100, confidence: .high, nutrients: .init(energyKcal: 100),
                matches: [.init(source: .ai_estimate, name: id, basis: .g, energyKcal: 100)])
        }
        let recognition = AiRecognition(
            id: "r1", status: .ready, source: .ai_photo, items: [item("a"), item("b"), item("c")],
            dishes: [.init(id: "d1", name: "Chili", eatenFraction: 0.5, itemIds: ["b"])], questions: [],
            answers: [], refined: false, answerable: false, createdAt: Date())
        let kept = RecognitionDraft.kept(
            recognition,
            choices: [
                "a": .init(pick: .estimate, grams: 50, included: false), "b": .init(pick: .estimate, grams: 300),
            ])
        // "c" has no choice yet: its default.
        #expect(kept.map(\.item.id) == ["b", "c"])
        #expect(kept.map(\.choice.grams) == [300, 100])
        let ingredients = kept.compactMap { RecognitionDraft.ingredient($0.item, $0.choice, food: nil) }
        #expect(ingredients.map(\.amount) == [300, 100] && ingredients.map(\.name) == ["b", "c"])
    }
}
