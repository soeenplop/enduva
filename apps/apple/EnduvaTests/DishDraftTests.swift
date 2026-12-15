import EnduvaKit
import Foundation
import Testing

@testable import Enduva

/// The recipe and dish form's draft (task 3.9): scaling from the original snapshot, validity and the payloads.
struct DishDraftTests {
    let oats = DishIngredient(
        foodSource: .bls, foodRef: "C133000", name: "Rolled oats", amount: 80, amountUnit: .g,
        nutrients: DiaryNutrients(energyKcal: 297.6, protein: 10.8))

    @Test func scalesAnAmountFromTheOriginalSnapshot() throws {
        var draft = DishDraft(name: "Porridge", ingredients: [oats], servings: 2)
        draft.ingredients[0].amount = 1
        draft.ingredients[0].amount = 160
        let recipe = try #require(draft.recipe)
        #expect(recipe.ingredients[0].amount == 160 && recipe.ingredients[0].nutrients.energyKcal == 595.2)
        #expect(draft.nutrients.energyKcal == 595.2 && draft.perServing?.energyKcal == 297.6)
    }

    @Test func isInvalidWithoutANameAnAmountOrIngredients() {
        #expect(DishDraft(name: " ", ingredients: [oats]).recipe == nil)
        #expect(DishDraft(name: "Porridge").recipe == nil)
        var missing = DishDraft(name: "Porridge", ingredients: [oats])
        missing.ingredients[0].amount = nil
        #expect(missing.recipe == nil)
    }

    @Test func comparesByContentSoAnUntouchedDishIsNotDirty() throws {
        let dish = DishData(
            recipeId: nil, name: "Porridge", ingredients: [oats], servings: 2, totalGrams: nil, cookedOn: "2027-01-15",
            finished: false)
        #expect(DishDraft(dish) == DishDraft(dish))
        let payload = try #require(DishDraft(dish).dish(recipeId: nil, cookedOn: "2027-01-15"))
        #expect(payload == dish)
    }

    @Test func aShareIsTypedInPercent() {
        #expect(DishPortionMode.fraction.portion(25) == .fraction(0.25))
        #expect(DishPortionMode.grams.portion(300) == .grams(300))
        #expect(NutritionFormat.share(0.5, locale: Locale(identifier: "en_US")) == "50%")
    }

    @Test func addsSeveralIngredientsUpToTheLimit() {
        var draft = DishDraft(name: "Porridge", ingredients: [oats])
        draft.ingredients.add([oats, oats])
        #expect(draft.ingredients.count == 3 && Set(draft.ingredients.map(\.id)).count == 3)
        draft.ingredients.add(Array(repeating: oats, count: DiaryLimits.recipeIngredients))
        #expect(draft.ingredients.count == DiaryLimits.recipeIngredients)
        draft.ingredients.add([oats])
        #expect(draft.ingredients.count == DiaryLimits.recipeIngredients)
    }
}
