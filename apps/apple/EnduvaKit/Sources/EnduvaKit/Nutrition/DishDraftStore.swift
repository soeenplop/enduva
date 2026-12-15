import Foundation
import Observation

/// A recipe or dish being created or edited and not saved yet (#663): kept on this device so a trip to the background
/// (or the system ending the app) while cooking doesn't lose it.
public struct SavedDishDraft: Codable, Equatable, Sendable {
    /// What the draft becomes when it is saved.
    public enum Target: Codable, Equatable, Sendable {
        case newRecipe
        case recipe(UUID)
        case newDish
    }

    /// One ingredient: the snapshot it started with and the amount typed, nil while it is empty.
    public struct Ingredient: Codable, Equatable, Sendable {
        public var base: DishIngredient
        public var amount: Double?

        public init(base: DishIngredient, amount: Double?) {
            self.base = base
            self.amount = amount
        }
    }

    public var target: Target
    public var name: String
    public var ingredients: [Ingredient]
    public var servings: Double?
    public var totalGrams: Double?

    public init(target: Target, name: String, ingredients: [Ingredient], servings: Double?, totalGrams: Double?) {
        self.target = target
        self.name = name
        self.ingredients = ingredients
        self.servings = servings
        self.totalGrams = totalGrams
    }
}

/// The one unsaved dish draft on this device, in `UserDefaults`. Saving or discarding the dish clears it.
@MainActor @Observable
public final class DishDraftStore {
    static let key = "enduva.nutrition.dishDraft"
    @ObservationIgnored private let defaults: UserDefaults

    /// The draft kept, if any.
    public private(set) var draft: SavedDishDraft?

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        draft = defaults.data(forKey: Self.key).flatMap { try? JSONDecoder().decode(SavedDishDraft.self, from: $0) }
    }

    /// Keeps `draft`, replacing any earlier one.
    public func save(_ draft: SavedDishDraft) {
        guard draft != self.draft, let data = try? JSONEncoder().encode(draft) else { return }
        defaults.set(data, forKey: Self.key)
        self.draft = draft
    }

    /// Drops the draft kept for `target`, or any draft without one.
    public func clear(_ target: SavedDishDraft.Target? = nil) {
        guard draft != nil, target == nil || draft?.target == target else { return }
        defaults.removeObject(forKey: Self.key)
        draft = nil
    }
}
