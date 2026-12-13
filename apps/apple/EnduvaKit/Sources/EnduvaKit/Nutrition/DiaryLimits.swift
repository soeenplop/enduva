import Foundation

/// The API's bounds for diary payloads (`packages/contracts/src/diary.ts`, `body.ts`). Checked before a change is
/// queued, so nothing that looks saved offline is rejected when it syncs; the forms use the same checks.
public enum DiaryLimits {
    public static let nameLength = 200
    public static let brandLength = 100
    public static let servingsCount = 10

    public static func isAmount(_ value: Double) -> Bool { value > 0 && value <= 10_000 }
    public static func isServingCount(_ value: Double) -> Bool { value > 0 && value <= 100 }
    public static func isServingGrams(_ value: Double) -> Bool { value > 0 && value <= 5000 }
    public static func isWater(_ ml: Double) -> Bool { ml > 0 && ml <= 5000 }
    public static func isWeight(_ kg: Double) -> Bool { kg >= 20 && kg <= 400 }

    /// A label or name: 1 to `max` characters once trimmed, or nil (left out). Counted in UTF-16 code units, as the
    /// API's Zod schemas count them: an emoji can take two.
    public static func isText(_ text: String?, max: Int) -> Bool {
        guard let text else { return true }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed.utf16.count <= max
    }

    /// Every known nutrient within its range: energy up to 100,000 kcal or 500,000 kJ, the rest up to 100 kg.
    public static func isValid(_ nutrients: DiaryNutrients) -> Bool {
        func within(_ value: Double?, _ max: Double) -> Bool { value.map { $0 >= 0 && $0 <= max } ?? true }
        let grams = [
            nutrients.protein, nutrients.fat, nutrients.saturatedFat, nutrients.carbohydrate, nutrients.sugar,
            nutrients.fibre, nutrients.salt, nutrients.water, nutrients.alcohol,
        ]
        return within(nutrients.energyKcal, 100_000) && within(nutrients.energyKj, 500_000)
            && grams.allSatisfy { within($0, 100_000) }
    }

    public static func isValid(_ entry: DiaryEntryData) -> Bool {
        isText(entry.name, max: nameLength) && isValid(entry.nutrients)
            && (entry.amount.map(isAmount) ?? true) && (entry.servingCount.map(isServingCount) ?? true)
            && (entry.foodSource == nil || (entry.name != nil && entry.amount != nil))
            && (entry.dishId == nil) == (entry.dishFraction == nil)
            && (entry.dishFraction.map { $0 > 0 && $0 <= 1 } ?? true)
            && (entry.dishId == nil || entry.foodSource == nil)
    }

    /// Ingredients per recipe or dish (`RECIPE_MAX_INGREDIENTS`).
    public static let recipeIngredients = 50

    public static func isYieldServings(_ value: Double) -> Bool { value > 0 && value <= 100 }
    public static func isYieldGrams(_ value: Double) -> Bool { value > 0 && value <= 50_000 }

    public static func isValid(_ ingredient: DishIngredient) -> Bool {
        isText(ingredient.name, max: nameLength) && isAmount(ingredient.amount) && isValid(ingredient.nutrients)
            && (ingredient.foodSource == nil) == (ingredient.foodRef == nil)
    }

    /// A recipe or dish: a name, 1 to 50 valid ingredients whose summed nutrients one diary entry can hold (so the whole
    /// batch can be logged), and servings and cooked weight within bounds.
    public static func isValid(name: String, _ yield: some DishYield) -> Bool {
        isText(name, max: nameLength) && !yield.ingredients.isEmpty
            && yield.ingredients.count <= recipeIngredients && yield.ingredients.allSatisfy(isValid)
            && isValid(DiaryMath.total(yield.ingredients.map(\.nutrients)))
            && (yield.servings.map(isYieldServings) ?? true) && (yield.totalGrams.map(isYieldGrams) ?? true)
    }

    public static func isValid(_ recipe: RecipeData) -> Bool { isValid(name: recipe.name, recipe) }
    public static func isValid(_ dish: DishData) -> Bool { isValid(name: dish.name, dish) }

    public static func isValid(_ food: CustomFoodData) -> Bool {
        isText(food.name, max: nameLength) && isText(food.brand, max: brandLength) && isValid(food.nutrients)
            && (food.servings ?? []).count <= servingsCount
            && (food.servings ?? []).allSatisfy { isServingGrams($0.grams) }
    }
}

extension DiaryLimits {
    /// Whether logging `portion` of `food` stays within the bounds: the amount, the serving count and the snapshot.
    public static func isValid(_ portion: Portion, of food: LoggableFood) -> Bool {
        guard let amount = portion.amount(of: food), isAmount(amount) else { return false }
        if case .serving(_, let count) = portion, !isServingCount(count) { return false }
        return isValid(DiaryMath.snapshot(per100: food.nutrients, amount: amount))
    }
}
