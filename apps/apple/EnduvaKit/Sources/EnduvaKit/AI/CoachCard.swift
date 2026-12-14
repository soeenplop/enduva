import Foundation

// The cards of the coach chat (#86, ADR-0011): one kind per object the coach changes. A new kind adds a case to
// `CoachCard.Content`, its type (the strength ones are in CoachStrengthCard.swift, the plan and
// activity ones in CoachEnduranceCard.swift) and its mapping in `APICoachSource.content`.

/// Energy in kcal, macros in g; nil where unknown.
public struct CoachMacros: Equatable, Sendable {
    public var energyKcal: Double?
    public var protein: Double?
    public var carbohydrate: Double?
    public var fat: Double?

    public init(energyKcal: Double? = nil, protein: Double? = nil, carbohydrate: Double? = nil, fat: Double? = nil) {
        self.energyKcal = energyKcal
        self.protein = protein
        self.carbohydrate = carbohydrate
        self.fat = fat
    }
}

/// One ingredient of a recipe or dish card.
public struct CoachIngredient: Equatable, Sendable {
    public var name: String
    public var amount: Double
    public var amountUnit: String
    public var energyKcal: Double?

    public init(name: String, amount: Double, amountUnit: String, energyKcal: Double? = nil) {
        self.name = name
        self.amount = amount
        self.amountUnit = amountUnit
        self.energyKcal = energyKcal
    }
}

/// A meal of the diary, as the change left it.
public struct CoachMealCard: Equatable, Sendable {
    public struct Item: Equatable, Sendable, Identifiable {
        public var id: String
        public var name: String?
        public var amount: Double?
        public var amountUnit: String?
        public var servingCount: Double?
        public var servingUnit: String?
        public var energyKcal: Double?
        /// Added or changed by this change.
        public var changed: Bool
        /// Removed by this change; not counted in the totals.
        public var removed: Bool

        public init(
            id: String, name: String?, amount: Double? = nil, amountUnit: String? = nil, servingCount: Double? = nil,
            servingUnit: String? = nil, energyKcal: Double? = nil, changed: Bool = false, removed: Bool = false
        ) {
            self.id = id
            self.name = name
            self.amount = amount
            self.amountUnit = amountUnit
            self.servingCount = servingCount
            self.servingUnit = servingUnit
            self.energyKcal = energyKcal
            self.changed = changed
            self.removed = removed
        }
    }

    /// The diary day, `YYYY-MM-DD`.
    public var date: String
    /// `breakfast`, `lunch`, `dinner` or `snack`.
    public var meal: String
    public var items: [Item]
    public var totals: CoachMacros

    public init(date: String, meal: String, items: [Item], totals: CoachMacros) {
        self.date = date
        self.meal = meal
        self.items = items
        self.totals = totals
    }
}

/// A recipe the coach created or changed.
public struct CoachRecipeCard: Equatable, Sendable {
    public var recipeId: UUID
    public var name: String
    public var servings: Double?
    public var totalGrams: Double?
    public var ingredients: [CoachIngredient]
    /// The whole recipe's totals.
    public var nutrients: CoachMacros

    public init(
        recipeId: UUID, name: String, servings: Double? = nil, totalGrams: Double? = nil,
        ingredients: [CoachIngredient], nutrients: CoachMacros
    ) {
        self.recipeId = recipeId
        self.name = name
        self.servings = servings
        self.totalGrams = totalGrams
        self.ingredients = ingredients
        self.nutrients = nutrients
    }
}

/// A cooked dish the coach created or changed, with the portions eaten from it.
public struct CoachDishCard: Equatable, Sendable {
    public struct Portion: Equatable, Sendable, Identifiable {
        public var id: String
        public var date: String
        public var meal: String
        /// Share of the batch, 0–1.
        public var fraction: Double
        public var energyKcal: Double?

        public init(id: String, date: String, meal: String, fraction: Double, energyKcal: Double? = nil) {
            self.id = id
            self.date = date
            self.meal = meal
            self.fraction = fraction
            self.energyKcal = energyKcal
        }
    }

    public var dishId: UUID
    public var name: String
    public var cookedOn: String
    public var finished: Bool
    /// Share of the batch left, 0–1.
    public var remainingFraction: Double
    public var ingredients: [CoachIngredient]
    /// The whole batch's totals.
    public var nutrients: CoachMacros
    public var portions: [Portion]

    public init(
        dishId: UUID, name: String, cookedOn: String, finished: Bool, remainingFraction: Double,
        ingredients: [CoachIngredient], nutrients: CoachMacros, portions: [Portion]
    ) {
        self.dishId = dishId
        self.name = name
        self.cookedOn = cookedOn
        self.finished = finished
        self.remainingFraction = remainingFraction
        self.ingredients = ingredients
        self.nutrients = nutrients
        self.portions = portions
    }
}

/// An overview of an object the coach created, changed or removed, as the change left it, with an undo.
public struct CoachCard: Equatable, Sendable, Identifiable {
    /// The card kinds this build knows; a card of another kind is skipped (ADR-0008, ADR-0011).
    public enum Content: Equatable, Sendable {
        case meal(CoachMealCard)
        case recipe(CoachRecipeCard)
        case dish(CoachDishCard)
        case workout(CoachWorkoutCard)
        case routine(CoachRoutineCard)
        case plan(CoachPlanCard)
        case sessions(CoachSessionsCard)
        case activity(CoachActivityCard)
    }

    public enum Action: Equatable, Sendable {
        case created
        case updated
        case deleted
    }

    /// The change's id; undoing uses it.
    public var id: UUID
    public var action: Action
    public var undoneAt: Date?
    public var content: Content

    /// The object no longer exists: a deletion, or a creation that was undone. Undoing a deletion brings it back.
    public var isGone: Bool { undoneAt == nil ? action == .deleted : action == .created }

    public init(id: UUID, action: Action, undoneAt: Date? = nil, content: Content) {
        self.id = id
        self.action = action
        self.undoneAt = undoneAt
        self.content = content
    }
}
