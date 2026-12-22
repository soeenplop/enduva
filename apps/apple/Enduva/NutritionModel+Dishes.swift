import EnduvaKit
import Foundation

/// The diary's recipes and dishes (task 3.9), apart from `NutritionModel` to keep it short.
extension NutritionModel {
    func dish(_ id: UUID) async -> DishState? { try? await diary.dish(id) }

    func saveRecipe(_ id: UUID?, _ recipe: RecipeData) async -> Bool {
        await change { try await $0.saveRecipe(id, recipe) }
    }

    func deleteRecipe(_ id: UUID) async -> Bool { await change { try await $0.deleteRecipe(id) } }

    /// Cooks the recipe on the day shown; returns the new dish.
    func cook(_ recipeId: UUID, servings: Double?, totalGrams: Double?) async -> UUID? {
        await produce { [date] in
            try await $0.cook(recipeId, cookedOn: date, servings: servings, totalGrams: totalGrams)
        }
    }

    /// Creates a dish cooked without a recipe; returns it.
    func createDish(_ dish: DishData) async -> UUID? { await produce { try await $0.saveDish(nil, dish) } }

    func saveDish(_ id: UUID, _ dish: DishData) async -> Bool { await change { try await $0.saveDish(id, dish) } }

    func logPortion(_ dishId: UUID, _ portion: DishPortion, meal: DiaryMeal) async -> Bool {
        await change { [date] in try await $0.logPortion(dishId, portion, meal: meal, date: date) }
    }

    func logRest(_ dishId: UUID, meal: DiaryMeal) async -> Bool {
        await change { [date] in try await $0.logRest(dishId, meal: meal, date: date) }
    }

    func finishDish(_ id: UUID) async -> Bool { await change { try await $0.finishDish(id) } }

    func saveDishAsNewRecipe(_ dishId: UUID, name: String) async -> Bool {
        await change { try await $0.saveDishAsNewRecipe(dishId, name: name) }
    }

    func updateRecipe(fromDish dishId: UUID) async -> Bool {
        await change { try await $0.updateRecipe(fromDish: dishId) }
    }
}
