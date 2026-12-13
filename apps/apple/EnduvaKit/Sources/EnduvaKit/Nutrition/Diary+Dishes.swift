import Foundation

/// A dish with what is left of it: 1 minus the shares of its live diary entries on this device.
public struct DishState: Sendable, Identifiable {
    public let item: SyncItem<DishData>
    /// Between 0 and 1, four decimals.
    public let remaining: Double

    public var id: UUID { item.id }
    public var hasLeftover: Bool { !item.payload.finished.isTrue && DishMath.hasLeftover(remaining) }
}

extension Bool? {
    var isTrue: Bool { self ?? false }
}

/// Recipes and dishes (task 3.9), offline like the rest of the diary: a dish, its portions and its remainder are
/// computed and written on the device and sent with the next sync. The server's REST endpoints do the same for the web.
extension Diary {
    // MARK: Recipes

    public func recipes() async throws -> [SyncItem<RecipeData>] {
        try await engine.items(RecipeEntity.self)
            .sorted { $0.payload.name.localizedStandardCompare($1.payload.name) == .orderedAscending }
    }

    public func recipe(_ id: UUID) async throws -> SyncItem<RecipeData>? {
        try await engine.item(RecipeEntity.self, id: id)
    }

    @discardableResult
    public func saveRecipe(_ id: UUID?, _ recipe: RecipeData) async throws -> UUID {
        guard DiaryLimits.isValid(recipe) else { throw DiaryError.invalidAmount }
        guard let id else { return try await engine.create(RecipeEntity.self, recipe) }
        try await engine.update(RecipeEntity.self, id: id, recipe)
        return id
    }

    /// Deletes the recipe; dishes cooked from it keep their snapshot.
    public func deleteRecipe(_ id: UUID) async throws { try await engine.delete(RecipeEntity.self, id: id) }

    /// Cooks the recipe: a new dish with a snapshot of its ingredients. `servings` and `totalGrams` override the
    /// recipe's yield for this batch (e.g. the weighed pot); nil keeps the recipe's.
    @discardableResult
    public func cook(_ recipeId: UUID, cookedOn: String, servings: Double?, totalGrams: Double?) async throws -> UUID {
        guard let recipe = try await recipe(recipeId)?.payload else { throw DiaryError.notFound }
        let dish = DishData(
            recipeId: recipeId.wire, name: recipe.name, ingredients: recipe.ingredients,
            servings: servings ?? recipe.servings, totalGrams: totalGrams ?? recipe.totalGrams, cookedOn: cookedOn,
            finished: false)
        return try await saveDish(nil, dish)
    }

    // MARK: Dishes

    public func dish(_ id: UUID) async throws -> DishState? {
        guard let item = try await engine.item(DishEntity.self, id: id) else { return nil }
        return DishState(item: item, remaining: try await remaining(id))
    }

    @discardableResult
    public func saveDish(_ id: UUID?, _ dish: DishData) async throws -> UUID {
        guard DiaryLimits.isValid(dish) else { throw DiaryError.invalidAmount }
        guard let id else { return try await engine.create(DishEntity.self, dish) }
        try await engine.update(DishEntity.self, id: id, dish)
        return id
    }

    /// Takes the dish off the leftovers without logging the rest (thrown or given away).
    public func finishDish(_ id: UUID) async throws {
        _ = try await engine.modify(DishEntity.self, id: id) { dish in
            dish.finished = true
            return true
        }
    }

    public func deleteDish(_ id: UUID) async throws { try await engine.delete(DishEntity.self, id: id) }

    /// The dishes with something left, newest cooked first.
    public func leftovers() async throws -> [DishState] {
        let eaten = try await eatenShares()
        return try await engine.items(DishEntity.self)
            .map { DishState(item: $0, remaining: DishMath.remaining(eaten[$0.id] ?? [])) }
            .filter(\.hasLeftover)
            .sorted { ($0.item.payload.cookedOn, $0.id.uuidString) > ($1.item.payload.cookedOn, $1.id.uuidString) }
    }

    /// What is left of the dish, from the diary entries on this device.
    public func remaining(_ dishId: UUID) async throws -> Double {
        DishMath.remaining(try await eatenShares()[dishId] ?? [])
    }

    /// Logs a portion of the dish to a meal. Refused when the dish is finished or has less left than the portion; within
    /// rounding of the remainder, exactly the remainder is logged (`DishMath.shareToLog`, as on the server).
    @discardableResult
    public func logPortion(_ dishId: UUID, _ portion: DishPortion, meal: DiaryMeal, date: String) async throws -> UUID {
        try await eat(dishId, meal: meal, date: date) { dish, _ in DishMath.fraction(dish, portion) }
    }

    /// Logs whatever is left of the dish, e.g. the leftovers the next day.
    @discardableResult
    public func logRest(_ dishId: UUID, meal: DiaryMeal, date: String) async throws -> UUID {
        try await eat(dishId, meal: meal, date: date) { _, remaining in remaining }
    }

    /// Saves the dish's ingredients and yield as a new recipe and links the dish to it.
    @discardableResult
    public func saveDishAsNewRecipe(_ dishId: UUID, name: String) async throws -> UUID {
        guard let dish = try await engine.item(DishEntity.self, id: dishId)?.payload else { throw DiaryError.notFound }
        let recipe = RecipeData(
            name: name, ingredients: dish.ingredients, servings: dish.servings, totalGrams: dish.totalGrams)
        let recipeId = try await saveRecipe(nil, recipe)
        _ = try await engine.modify(DishEntity.self, id: dishId) { dish in
            dish.recipeId = recipeId.wire
            return true
        }
        return recipeId
    }

    /// Writes the dish's ingredients and yield back to the recipe it was cooked from; its name stays.
    public func updateRecipe(fromDish dishId: UUID) async throws {
        guard let dish = try await engine.item(DishEntity.self, id: dishId)?.payload,
            let recipeId = dish.recipeId.flatMap(UUID.init(uuidString:)),
            let recipe = try await recipe(recipeId)?.payload
        else { throw DiaryError.notFound }
        try await saveRecipe(
            recipeId,
            RecipeData(
                name: recipe.name, ingredients: dish.ingredients, servings: dish.servings, totalGrams: dish.totalGrams))
    }

    private func eat(
        _ dishId: UUID, meal: DiaryMeal, date: String, choose: (DishData, Double) -> Double?
    ) async throws -> UUID {
        guard let state = try await dish(dishId) else { throw DiaryError.notFound }
        guard state.hasLeftover else { throw DiaryError.exceedsRemainder }
        guard let chosen = choose(state.item.payload, state.remaining) else { throw DiaryError.invalidAmount }
        guard let fraction = DishMath.shareToLog(chosen, remaining: state.remaining) else {
            throw DiaryError.exceedsRemainder
        }
        let entry = Self.dishEntry(state.item.payload, id: dishId, fraction: fraction, meal: meal, date: date)
        guard DiaryLimits.isValid(entry) else { throw DiaryError.invalidAmount }
        return try await engine.create(DiaryEntryEntity.self, entry)
    }

    /// The diary entry for a share of a dish: its name, the share's snapshot, and grams and servings where they are
    /// within the entry's bounds. The same as the server's (`DishesController.eat`).
    static func dishEntry(_ dish: DishData, id: UUID, fraction: Double, meal: DiaryMeal, date: String)
        -> DiaryEntryData
    {
        let amount = DishMath.amount(dish, fraction: fraction)
        let grams = amount.grams.flatMap { DiaryLimits.isAmount($0) ? $0 : nil }
        let servings = amount.servings.flatMap { DiaryLimits.isServingCount($0) ? $0 : nil }
        return DiaryEntryData(
            date: date, meal: meal, name: dish.name, amount: grams, amountUnit: grams == nil ? nil : .g,
            servingUnit: servings == nil ? nil : .portion, servingCount: servings, nutrients: amount.nutrients,
            source: .manual, dishId: id.wire, dishFraction: fraction)
    }

    /// The shares eaten of each dish, by its id.
    private func eatenShares() async throws -> [UUID: [Double]] {
        var shares: [UUID: [Double]] = [:]
        for entry in try await engine.items(DiaryEntryEntity.self) {
            guard let id = entry.payload.dishId.flatMap(UUID.init(uuidString:)),
                let fraction = entry.payload.dishFraction
            else { continue }
            shares[id, default: []].append(fraction)
        }
        return shares
    }
}

extension Diary {
    /// Correct the batch and just this logged share. Other meals keep their snapshots.
    public func correctIngredients(
        _ ingredients: [DishIngredient], dish: DishState, entry: SyncItem<DiaryEntryData>, meal: DiaryMeal
    ) async throws {
        try await engine.correctIngredients(ingredients, dish: dish, entry: entry, meal: meal)
    }
}

extension SyncEngine {
    fileprivate func correctIngredients(
        _ ingredients: [DishIngredient], dish: DishState, entry: SyncItem<DiaryEntryData>, meal: DiaryMeal
    ) throws {
        try write {
            guard var batch = try item(DishEntity.self, id: dish.id)?.payload, batch == dish.item.payload,
                var portion = try item(DiaryEntryEntity.self, id: entry.id)?.payload, portion == entry.payload,
                portion.dishId.flatMap(UUID.init(uuidString:)) == dish.id, let fraction = portion.dishFraction
            else { throw DiaryError.notFound }
            batch.ingredients = ingredients
            guard DiaryLimits.isValid(batch) else { throw DiaryError.invalidAmount }
            let updated = Diary.dishEntry(batch, id: dish.id, fraction: fraction, meal: meal, date: portion.date)
            portion.meal = meal
            portion.nutrients = updated.nutrients
            portion.amount = updated.amount
            portion.amountUnit = updated.amountUnit
            guard DiaryLimits.isValid(portion) else { throw DiaryError.invalidAmount }
            try stageUpdate(DishEntity.key, id: dish.id, DishEntity.encode(batch))
            try stageUpdate(DiaryEntryEntity.key, id: entry.id, DiaryEntryEntity.encode(portion))
        }
    }
}
