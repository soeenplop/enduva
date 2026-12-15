import EnduvaKit
import Foundation

/// One ingredient being edited: the snapshot it started with and the amount typed in. Scaling always starts from that
/// snapshot, so typing "1", "15", "150" doesn't round three times.
struct IngredientDraft: Identifiable, Equatable {
    let id = UUID()
    let base: DishIngredient
    var amount: Double?

    init(_ ingredient: DishIngredient) {
        self.init(base: ingredient, amount: ingredient.amount)
    }

    init(base: DishIngredient, amount: Double?) {
        self.base = base
        self.amount = amount
    }

    /// Equal by content: a row's id only keeps SwiftUI's rows apart.
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.base == rhs.base && lhs.amount == rhs.amount }

    /// The ingredient with the typed amount; nil while the amount is missing or outside the bounds.
    var ingredient: DishIngredient? {
        guard let amount else { return nil }
        return amount == base.amount ? base : DishMath.scaled(base, amount: amount)
    }
}

/// A recipe or dish being edited (task 3.9): its name, ingredients and yield, turned into a payload once valid.
struct DishDraft: Equatable {
    var name: String
    var ingredients: [IngredientDraft]
    var servings: Double?
    var totalGrams: Double?

    init(name: String = "", ingredients: [DishIngredient] = [], servings: Double? = nil, totalGrams: Double? = nil) {
        self.name = name
        self.ingredients = ingredients.map(IngredientDraft.init)
        self.servings = servings
        self.totalGrams = totalGrams
    }

    init(_ recipe: RecipeData) {
        self.init(
            name: recipe.name, ingredients: recipe.ingredients, servings: recipe.servings,
            totalGrams: recipe.totalGrams)
    }

    init(_ dish: DishData) {
        self.init(name: dish.name, ingredients: dish.ingredients, servings: dish.servings, totalGrams: dish.totalGrams)
    }

    /// The draft kept on this device (#663), with the amounts as typed.
    init(_ saved: SavedDishDraft) {
        self.init(name: saved.name, servings: saved.servings, totalGrams: saved.totalGrams)
        ingredients = saved.ingredients.map { IngredientDraft(base: $0.base, amount: $0.amount) }
    }

    func saved(_ target: SavedDishDraft.Target) -> SavedDishDraft {
        SavedDishDraft(
            target: target, name: name, ingredients: ingredients.map { .init(base: $0.base, amount: $0.amount) },
            servings: servings, totalGrams: totalGrams)
    }

    private var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Every ingredient with a valid amount; nil if one has none.
    private var resolved: [DishIngredient]? {
        let all = ingredients.compactMap(\.ingredient)
        return all.count == ingredients.count ? all : nil
    }

    /// The recipe, within the API's bounds; nil otherwise.
    var recipe: RecipeData? {
        guard let resolved else { return nil }
        let recipe = RecipeData(name: trimmedName, ingredients: resolved, servings: servings, totalGrams: totalGrams)
        return DiaryLimits.isValid(recipe) ? recipe : nil
    }

    /// The dish, keeping what the draft doesn't edit from `base`; nil outside the API's bounds.
    func dish(recipeId: String?, cookedOn: String, finished: Bool = false) -> DishData? {
        guard let recipe else { return nil }
        return DishData(
            recipeId: recipeId, name: recipe.name, ingredients: recipe.ingredients, servings: recipe.servings,
            totalGrams: recipe.totalGrams, cookedOn: cookedOn, finished: finished)
    }

    /// The batch's nutrients as typed so far (ingredients without a valid amount left out).
    var nutrients: DiaryNutrients { DiaryMath.total(ingredients.compactMap(\.ingredient).map(\.nutrients)) }

    /// One serving's nutrients, or nil without a serving count.
    var perServing: DiaryNutrients? {
        guard let servings, servings > 0 else { return nil }
        return DiaryMath.scale(nutrients, by: 1 / servings)
    }
}

/// How the dish screen asks for a portion: a share of the whole batch, servings or grams.
enum DishPortionMode: String, CaseIterable, Identifiable {
    case fraction, servings, grams
    var id: String { rawValue }

    /// The portion for the typed value; a share is typed in percent.
    func portion(_ value: Double) -> DishPortion {
        switch self {
        case .fraction: .fraction(value / 100)
        case .servings: .servings(value)
        case .grams: .grams(value)
        }
    }
}

extension NutritionFormat {
    /// A share of a dish in whole percent, e.g. "25 %" (the locale's style).
    static func share(_ fraction: Double, locale: Locale = .current) -> String {
        fraction.formatted(.percent.precision(.fractionLength(0)).locale(locale))
    }
}

extension [IngredientDraft] {
    /// Appends new ingredients, one picked or the items of a recognition (#649), up to the API's limit.
    mutating func add(_ new: [DishIngredient]) {
        let room = Swift.max(0, DiaryLimits.recipeIngredients - count)
        append(contentsOf: new.prefix(room).map(IngredientDraft.init))
    }
}
