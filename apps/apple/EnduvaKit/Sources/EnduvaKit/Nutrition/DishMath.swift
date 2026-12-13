import Foundation

/// What a recipe or dish yields: its ingredients, and servings and/or the total cooked weight (task 3.9).
public protocol DishYield {
    var ingredients: [DishIngredient] { get }
    var servings: Double? { get }
    var totalGrams: Double? { get }
}

extension RecipeData: DishYield {}
extension DishData: DishYield {}

/// How much of a dish a diary entry eats.
public enum DishPortion: Sendable, Hashable {
    case fraction(Double)
    case servings(Double)
    case grams(Double)
}

/// What a share of a dish amounts to: its nutrient snapshot, grams and servings where the dish knows them.
public struct DishPortionAmount: Sendable, Hashable {
    public let fraction: Double
    public let nutrients: DiaryNutrients
    /// One decimal; nil when the dish has no weight.
    public let grams: Double?
    /// Two decimals; nil when the dish has no serving count.
    public let servings: Double?
}

/// The arithmetic of a cooked batch, the same as `packages/domain/src/nutrition/dish.ts`: a dish's nutrients are the
/// sum of its ingredients' snapshots, a diary entry eats a share of it, and its remainder is 1 minus the shares of its
/// entries. Computed on the device, so logging a portion works offline.
public enum DishMath {
    /// How far a portion's share may be from the remainder and still count as the rest: shares have four decimals, so
    /// three thirds leave 0.0001. Within it a portion takes exactly the remainder (`shareToLog`); more is refused.
    public static let shareSlack = 0.0005

    static func round4(_ value: Double) -> Double { (value * 10_000).rounded(.toNearestOrAwayFromZero) / 10_000 }

    /// The whole batch's nutrients.
    public static func nutrients(_ dish: some DishYield) -> DiaryNutrients {
        DiaryMath.total(dish.ingredients.map(\.nutrients))
    }

    /// One serving's nutrients, or nil without a serving count.
    public static func perServing(_ dish: some DishYield) -> DiaryNutrients? {
        dish.servings.map { DiaryMath.scale(nutrients(dish), by: 1 / $0) }
    }

    /// The batch's weight in grams: the cooked weight if known, else the raw ingredients' sum; nil if neither.
    public static func weightGrams(_ dish: some DishYield) -> Double? {
        if let total = dish.totalGrams { return total }
        let raw = dish.ingredients.reduce(0) { $0 + $1.amount }
        return raw > 0 ? raw : nil
    }

    /// The share of the dish a portion stands for, four decimals; nil when it can't be computed (servings of a dish
    /// without a serving count, a non-positive value, or more than the whole dish).
    public static func fraction(_ dish: some DishYield, _ portion: DishPortion) -> Double? {
        let share: Double
        switch portion {
        case .fraction(let value):
            guard value > 0, value.isFinite else { return nil }
            share = value
        case .servings(let value):
            guard value > 0, value.isFinite, let servings = dish.servings else { return nil }
            share = value / servings
        case .grams(let value):
            guard value > 0, value.isFinite, let weight = weightGrams(dish) else { return nil }
            share = value / weight
        }
        let rounded = round4(share)
        return rounded > 0 && rounded <= 1 ? rounded : nil
    }

    /// What is left of a dish after the given shares were eaten: between 0 and 1, four decimals.
    public static func remaining(_ eaten: [Double]) -> Double {
        min(1, max(0, round4(1 - eaten.reduce(0, +))))
    }

    /// The dish still has something left to eat: any positive remainder can be logged as the rest.
    public static func hasLeftover(_ remaining: Double) -> Bool { remaining > 0 }

    /// The share to log for a portion of a dish with `remaining` left: the portion's, or exactly the remainder within
    /// rounding of it (`shareSlack`); nil when the portion is more than what is left.
    public static func shareToLog(_ fraction: Double, remaining: Double) -> Double? {
        guard hasLeftover(remaining) else { return nil }
        if abs(fraction - remaining) <= shareSlack { return remaining }
        return fraction < remaining ? fraction : nil
    }

    public static func amount(_ dish: some DishYield, fraction: Double) -> DishPortionAmount {
        DishPortionAmount(
            fraction: fraction,
            nutrients: DiaryMath.scale(nutrients(dish), by: fraction),
            grams: weightGrams(dish).map { ($0 * fraction * 10).rounded(.toNearestOrAwayFromZero) / 10 },
            servings: dish.servings.map { DiaryMath.round($0 * fraction) })
    }

    /// The ingredient with its amount, and its snapshot scaled to match; nil for an amount outside the API's bounds.
    public static func scaled(_ ingredient: DishIngredient, amount: Double) -> DishIngredient? {
        guard DiaryLimits.isAmount(amount), ingredient.amount > 0 else { return nil }
        var scaled = ingredient
        scaled.amount = amount
        scaled.nutrients = DiaryMath.scale(ingredient.nutrients, by: amount / ingredient.amount)
        return scaled
    }

    /// A food's amount as an ingredient: its name and the snapshot of that amount.
    public static func ingredient(_ food: LoggableFood, amount: Double) -> DishIngredient {
        DishIngredient(
            foodSource: .init(rawValue: food.source.rawValue), foodRef: food.ref, name: food.name, amount: amount,
            amountUnit: food.basis, nutrients: DiaryMath.snapshot(per100: food.nutrients, amount: amount))
    }
}
