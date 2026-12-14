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

    /// Parses a positive user-entered quantity: decimals (`.` or `,`), ASCII/Unicode fractions (`1/2`, `1 1/2`, `1⁄4`),
    /// and Unicode vulgar fractions (`¼`, `½`, `1¼`, `1 ½`). Returns nil for empty, non-positive, or malformed input.
    public static func parseQuantity(_ text: String, locale: Locale = .current) -> Double? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if let vulgar = parseVulgarFraction(trimmed) { return vulgar > 0 ? vulgar : nil }
        if let slash = parseSlashFraction(trimmed) { return slash }
        guard let decimal = parseDecimal(trimmed, locale: locale), decimal > 0 else { return nil }
        return decimal
    }

    /// Parses a non-negative plain decimal using `.`, `,`, or the locale's decimal separator (no signs or grouping).
    public static func parseDecimal(_ text: String, locale: Locale = .current) -> Double? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let separators = decimalSeparators(for: locale)
        let parts = trimmed.split(omittingEmptySubsequences: false) { separators.contains($0) }
        guard parts.count <= 2,
            parts.allSatisfy({ $0.allSatisfy { $0.isASCII && $0.isWholeNumber } }),
            parts.contains(where: { !$0.isEmpty })
        else { return nil }
        return Double(parts.joined(separator: ".")).flatMap { $0.isFinite ? $0 : nil }
    }

    private static func decimalSeparators(for locale: Locale) -> Set<Character> {
        var separators: Set<Character> = [".", ","]
        if let separator = locale.decimalSeparator, separator.count == 1, let first = separator.first {
            separators.insert(first)
        }
        return separators
    }

    private static let vulgarFractions: [Character: Double] = [
        "¼": 1.0 / 4.0, "½": 1.0 / 2.0, "¾": 3.0 / 4.0,
        "⅐": 1.0 / 7.0, "⅑": 1.0 / 9.0, "⅒": 1.0 / 10.0,
        "⅓": 1.0 / 3.0, "⅔": 2.0 / 3.0,
        "⅕": 1.0 / 5.0, "⅖": 2.0 / 5.0, "⅗": 3.0 / 5.0, "⅘": 4.0 / 5.0,
        "⅙": 1.0 / 6.0, "⅚": 5.0 / 6.0,
        "⅛": 1.0 / 8.0, "⅜": 3.0 / 8.0, "⅝": 5.0 / 8.0, "⅞": 7.0 / 8.0,
    ]

    private static func parseWholeNumber(_ text: String) -> Double? {
        guard !text.isEmpty, text.allSatisfy({ $0.isASCII && $0.isWholeNumber }),
            let value = Double(text), value.isFinite
        else { return nil }
        return value
    }

    private static func parseVulgarFraction(_ trimmed: String) -> Double? {
        guard let last = trimmed.last, let fraction = vulgarFractions[last] else { return nil }
        let prefix = trimmed.dropLast().trimmingCharacters(in: .whitespaces)
        if prefix.isEmpty { return fraction }
        guard let whole = parseWholeNumber(prefix) else { return nil }
        let total = whole + fraction
        return total.isFinite ? total : nil
    }

    private static func parseSlashFraction(_ trimmed: String) -> Double? {
        let normalized = trimmed.replacingOccurrences(of: "⁄", with: "/").replacingOccurrences(of: "∕", with: "/")
        let parts = normalized.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 2,
            let denominator = parseWholeNumber(parts[1].trimmingCharacters(in: .whitespaces)),
            denominator > 0
        else { return nil }
        let leftParts = parts[0].split(whereSeparator: \.isWhitespace).map(String.init)
        guard let value = fractionValue(leftParts: leftParts, denominator: denominator),
            value.isFinite, value > 0
        else { return nil }
        return value
    }

    private static func fractionValue(leftParts: [String], denominator: Double) -> Double? {
        if leftParts.count == 1, let numerator = parseWholeNumber(leftParts[0]), numerator > 0 {
            return numerator / denominator
        }
        if leftParts.count == 2, let whole = parseWholeNumber(leftParts[0]),
            let numerator = parseWholeNumber(leftParts[1]), numerator > 0
        {
            return whole + numerator / denominator
        }
        return nil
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
    public let imageUrl: String?
    public let quantity: String?
    public let designation: String?
    public let basis: AmountUnit
    public let nutrients: DiaryNutrients
    public let servings: [Serving]

    public var id: String { "\(source.rawValue)/\(ref)" }

    public init(
        source: DiaryFoodSource, ref: String, name: String, brand: String?, basis: AmountUnit,
        nutrients: DiaryNutrients, servings: [Serving], imageUrl: String? = nil, quantity: String? = nil,
        designation: String? = nil
    ) {
        self.source = source
        self.ref = ref
        self.name = name
        self.brand = brand
        self.imageUrl = imageUrl
        self.quantity = quantity
        self.designation = designation
        self.basis = basis
        self.nutrients = nutrients
        self.servings = servings
    }

    public init(catalog food: CatalogFood) {
        self.init(
            source: food.source == .bls ? .bls : .off, ref: food.ref, name: food.name, brand: food.brand,
            basis: food.basis == .ml ? .ml : .g, nutrients: DiaryNutrients(food.nutrients),
            servings: food.servings.map { Serving(unit: $0.unit, grams: $0.grams) }, imageUrl: food.imageUrl,
            quantity: food.quantity, designation: food.designation ?? food.note)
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
    /// A quick-pick serving count shown in the portion picker.
    public struct QuickCount: Sendable, Hashable, Identifiable {
        public let id: String
        public let label: String
        public let value: Double

        public init(id: String, label: String, value: Double) {
            self.id = id
            self.label = label
            self.value = value
        }
    }

    /// Quick-pick counts shown when logging by serving unit.
    public static let quickCounts: [QuickCount] = [
        QuickCount(id: "0.25", label: "¼", value: 0.25),
        QuickCount(id: "0.5", label: "½", value: 0.5),
        QuickCount(id: "1", label: "1", value: 1),
        QuickCount(id: "2", label: "2", value: 2),
        QuickCount(id: "3", label: "3", value: 3),
    ]

    case base(Double)
    case serving(ServingUnit, count: Double)

    /// The default portion when logging `food`: the last logged portion if still valid on the food (falling back to
    /// its base amount if that serving unit is no longer on the food), else 1 `portion` if the food defines one, else
    /// 100 g/ml.
    public static func `default`(for food: LoggableFood, lastLogged: DiaryEntryData?) -> Portion {
        if let lastLogged, let logged = Portion(entry: lastLogged) {
            if case .serving(let unit, let count) = logged, count.isFinite, count > 0,
                food.servings.contains(where: { $0.unit == unit })
            {
                return .serving(unit, count: count)
            }
            if let amount = lastLogged.amount, amount.isFinite, amount > 0 {
                return .base(amount)
            }
        }
        if food.servings.contains(where: { $0.unit == .portion }) {
            return .serving(.portion, count: 1)
        }
        return .base(100)
    }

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
