import EnduvaAPIClient
import Foundation

// The diary's arithmetic, exactly as the web computes it (task 3.6, `apps/web/src/nutrition/diary.ts`): the nutrient
// snapshot of a logged amount from the food's values per 100 g or ml (the API stores it as sent), and local days.

public enum DiaryMath {
    /// Two decimals for every value: enough for sums, no float noise in the payload, and a small enough rounding error
    /// that re-scaling a snapshot (when its food is gone) stays close.
    static func round(_ value: Double) -> Double { (value * 100).rounded(.toNearestOrAwayFromZero) / 100 }

    /// Every nutrient times `factor`; unknown (nil) stays unknown.
    public static func scale(_ nutrients: DiaryNutrients, by factor: Double) -> DiaryNutrients {
        let scaled = { (value: Double?) in value.map { round($0 * factor) } }
        return DiaryNutrients(
            energyKcal: scaled(nutrients.energyKcal), energyKj: scaled(nutrients.energyKj),
            protein: scaled(nutrients.protein), fat: scaled(nutrients.fat),
            saturatedFat: scaled(nutrients.saturatedFat), carbohydrate: scaled(nutrients.carbohydrate),
            sugar: scaled(nutrients.sugar), fibre: scaled(nutrients.fibre), salt: scaled(nutrients.salt),
            water: scaled(nutrients.water), alcohol: scaled(nutrients.alcohol))
    }

    /// The snapshot of `amount` g or ml of a food whose nutrients are per 100 g or ml.
    public static func snapshot(per100: DiaryNutrients, amount: Double) -> DiaryNutrients {
        scale(per100, by: amount / 100)
    }

    /// The snapshot of an edited entry. With the same amount (another meal, say) it stays exactly as stored: the
    /// snapshot is history, and the food may have changed since. A new amount is recomputed from the food's values per
    /// 100 g or ml while that food is known (`per100`), else the stored snapshot is scaled by the amounts.
    public static func editedSnapshot(
        stored: DiaryNutrients, oldAmount: Double, amount: Double, per100: DiaryNutrients?
    ) -> DiaryNutrients {
        if amount == oldAmount { return stored }
        guard let per100 else { return scale(stored, by: amount / oldAmount) }
        return snapshot(per100: per100, amount: amount)
    }

    /// The sum of the snapshots; a nutrient no entry knows stays unknown.
    public static func total(_ all: [DiaryNutrients]) -> DiaryNutrients {
        func sum(_ key: KeyPath<DiaryNutrients, Double?>) -> Double? {
            let values = all.compactMap { $0[keyPath: key] }
            return values.isEmpty ? nil : round(values.reduce(0, +))
        }
        return DiaryNutrients(
            energyKcal: sum(\.energyKcal), energyKj: sum(\.energyKj), protein: sum(\.protein), fat: sum(\.fat),
            saturatedFat: sum(\.saturatedFat), carbohydrate: sum(\.carbohydrate), sugar: sum(\.sugar),
            fibre: sum(\.fibre), salt: sum(\.salt), water: sum(\.water), alcohol: sum(\.alcohol))
    }

    /// The calendar day of `date` in `timeZone`, as the API's `YYYY-MM-DD`.
    public static func day(_ date: Date, timeZone: TimeZone = .current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// `day` moved by `days` calendar days; `day` itself when it isn't a valid day.
    public static func addDays(_ day: String, _ days: Int) -> String {
        guard let date = self.date(day) else { return day }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return self.day(calendar.date(byAdding: .day, value: days, to: date) ?? date, timeZone: .gmt)
    }

    /// Midnight UTC of a `YYYY-MM-DD` day, for formatting and arithmetic.
    public static func date(_ day: String) -> Date? {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = .gmt
        formatter.dateFormat = "yyyy-MM-dd"
        guard let date = formatter.date(from: day), formatter.string(from: date) == day else { return nil }
        return date
    }
}

extension DiaryNutrients {
    /// The catalog's values per 100 g or ml as diary nutrients (the same fields).
    init(_ food: Components.Schemas.FoodNutrients) {
        self.init(
            energyKcal: food.energyKcal, energyKj: food.energyKj, protein: food.protein, fat: food.fat,
            saturatedFat: food.saturatedFat, carbohydrate: food.carbohydrate, sugar: food.sugar, fibre: food.fibre,
            salt: food.salt, water: food.water, alcohol: food.alcohol)
    }
}

/// A food the diary can log: a catalog food, one of the user's custom foods, or a food known only from an earlier
/// entry (offline recents), with its nutrients per 100 g or ml.
public struct LoggableFood: Codable, Sendable, Hashable, Identifiable {
    public struct Serving: Codable, Sendable, Hashable {
        public let unit: ServingUnit
        public let grams: Double

        public init(unit: ServingUnit, grams: Double) {
            self.unit = unit
            self.grams = grams
        }
    }

    public let source: DiaryFoodSource
    public let ref: String
    public let name: String
    public let brand: String?
    public let basis: AmountUnit
    public let nutrients: DiaryNutrients
    public let servings: [Serving]

    public var id: String { "\(source.rawValue)/\(ref)" }

    public init(
        source: DiaryFoodSource, ref: String, name: String, brand: String?, basis: AmountUnit,
        nutrients: DiaryNutrients, servings: [Serving]
    ) {
        self.source = source
        self.ref = ref
        self.name = name
        self.brand = brand
        self.basis = basis
        self.nutrients = nutrients
        self.servings = servings
    }

    public init(catalog food: CatalogFood) {
        self.init(
            source: food.source == .bls ? .bls : .off, ref: food.ref, name: food.name, brand: food.brand,
            basis: food.basis == .ml ? .ml : .g, nutrients: DiaryNutrients(food.nutrients),
            servings: food.servings.map { Serving(unit: $0.unit, grams: $0.grams) })
    }

    public init(custom id: UUID, _ food: CustomFoodData) {
        self.init(
            source: .custom, ref: id.wire, name: food.name, brand: food.brand, basis: food.basis,
            nutrients: food.nutrients, servings: (food.servings ?? []).map { Serving(unit: $0.unit, grams: $0.grams) })
    }

    /// The food of an earlier entry, its values per 100 derived from the snapshot; nil for a quick-add. Used while the
    /// food itself can't be read (offline), so it has no servings.
    public init?(entry: DiaryEntryData) {
        guard let source = entry.foodSource.flatMap({ DiaryFoodSource(rawValue: $0.rawValue) }),
            let ref = entry.foodRef, let amount = entry.amount, amount > 0
        else { return nil }
        self.init(
            source: source, ref: ref, name: entry.name ?? ref, brand: nil,
            basis: entry.amountUnit == .ml ? .ml : .g, nutrients: DiaryMath.scale(entry.nutrients, by: 100 / amount),
            servings: [])
    }
}

/// How the amount is chosen: grams (or ml) directly, or a count of one of the food's servings.
public enum Portion: Sendable, Hashable {
    case base(Double)
    case serving(ServingUnit, count: Double)

    /// The amount in g or ml it stands for; nil for a serving the food doesn't have.
    public func amount(of food: LoggableFood) -> Double? {
        switch self {
        case .base(let amount): return amount
        case .serving(let unit, let count):
            guard let serving = food.servings.first(where: { $0.unit == unit }) else { return nil }
            return (serving.grams * count * 10).rounded(.toNearestOrAwayFromZero) / 10
        }
    }

    /// The portion an entry was logged with.
    public init?(entry: DiaryEntryData) {
        if let unit = entry.servingUnit.flatMap({ ServingUnit(rawValue: $0.rawValue) }), let count = entry.servingCount
        {
            self = .serving(unit, count: count)
        } else if let amount = entry.amount {
            self = .base(amount)
        } else {
            return nil
        }
    }
}
