import EnduvaAPIClient
import Foundation

/// What the user keeps of one recognised item: a catalog match or the AI's own estimate, and the amount.
public struct RecognitionChoice: Sendable, Hashable {
    public enum Pick: Sendable, Hashable {
        /// The item's catalog match at this index (`RecognitionDraft.catalogMatches`).
        case match(Int)
        /// The item's own nutrient estimate, scaled to the amount.
        case estimate
    }

    public var pick: Pick
    /// In g, or ml for a food measured in ml.
    public var grams: Double
    public var included = true

    public init(pick: Pick, grams: Double, included: Bool = true) {
        self.pick = pick
        self.grams = grams
        self.included = included
    }
}

/// Turns recognised items into diary entries (tasks 3.8b and 3.8d): a catalog match is logged like a food from the
/// catalog, the AI estimate like a quick-add with a name and amount. Either way the entry's source is the
/// recognition's (`ai_photo` or `ai_text`).
public enum RecognitionDraft {
    /// The item's catalog candidates, best first; without the `ai_estimate` stand-in, as the estimate is always
    /// offered.
    public static func catalogMatches(_ item: AiRecognitionItem) -> [AiRecognitionMatch] {
        item.matches.filter { $0.source != .ai_estimate && $0.ref != nil }
    }

    /// The best catalog match, else the estimate, with the AI's amount.
    public static func defaultChoice(_ item: AiRecognitionItem) -> RecognitionChoice {
        RecognitionChoice(pick: catalogMatches(item).isEmpty ? .estimate : .match(0), grams: item.grams)
    }

    /// The food a catalog match stands for, with the values per 100 g or ml the match carries. The full food from the
    /// catalog replaces it when it can be read.
    public static func food(_ match: AiRecognitionMatch) -> LoggableFood? {
        guard let ref = match.ref, let source = DiaryFoodSource(rawValue: match.source.rawValue) else { return nil }
        return LoggableFood(
            source: source, ref: ref, name: match.name, brand: match.brand, basis: match.basis == .ml ? .ml : .g,
            nutrients: DiaryNutrients(
                energyKcal: match.energyKcal, protein: match.protein, fat: match.fat,
                carbohydrate: match.carbohydrate),
            servings: [])
    }

    /// The picked catalog match, nil for the estimate.
    public static func match(_ item: AiRecognitionItem, _ choice: RecognitionChoice) -> AiRecognitionMatch? {
        guard case .match(let index) = choice.pick else { return nil }
        let matches = catalogMatches(item)
        return matches.indices.contains(index) ? matches[index] : nil
    }

    /// The diary entry for an included item; `food` is the picked match's food from the catalog when it was read.
    /// Nil when the item is left out or its values are out of the API's bounds.
    public static func entry(
        _ item: AiRecognitionItem, _ choice: RecognitionChoice, food: LoggableFood?, meal: DiaryMeal, date: String,
        source: AiRecognition.sourcePayload
    ) -> DiaryEntryData? {
        guard choice.included, DiaryLimits.isAmount(choice.grams) else { return nil }
        var entry: DiaryEntryData
        if let match = match(item, choice), let food = food ?? Self.food(match) {
            entry = Diary.entry(food, .base(choice.grams), choice.grams, meal: meal, date: date)
        } else {
            entry = DiaryEntryData(
                date: date, meal: meal, name: String(item.name.prefix(DiaryLimits.nameLength)), amount: choice.grams,
                amountUnit: .g, nutrients: estimate(item, grams: choice.grams), source: .manual)
        }
        entry.source = source == .ai_photo ? .ai_photo : .ai_text
        return DiaryLimits.isValid(entry) ? entry : nil
    }

    /// The item's own estimate, scaled from its grams to `grams`.
    public static func estimate(_ item: AiRecognitionItem, grams: Double) -> DiaryNutrients {
        let own = item.nutrients
        return DiaryMath.scale(
            DiaryNutrients(
                energyKcal: own.energyKcal, energyKj: own.energyKj, protein: own.protein, fat: own.fat,
                saturatedFat: own.saturatedFat, carbohydrate: own.carbohydrate, sugar: own.sugar, fibre: own.fibre,
                salt: own.salt, water: own.water, alcohol: own.alcohol),
            by: grams / item.grams)
    }

    /// The energy of a choice, for the review's preview.
    public static func kcal(_ item: AiRecognitionItem, _ choice: RecognitionChoice) -> Double? {
        if let match = match(item, choice) { return match.energyKcal.map { DiaryMath.round($0 * choice.grams / 100) } }
        return estimate(item, grams: choice.grams).energyKcal
    }
}

extension Diary {
    /// Logs the confirmed items of a recognition, all or none: every entry is checked before the first is queued.
    public func logRecognized(_ entries: [DiaryEntryData]) async throws {
        guard !entries.isEmpty, entries.allSatisfy(DiaryLimits.isValid) else { throw DiaryError.invalidAmount }
        for entry in entries { try await engine.create(DiaryEntryEntity.self, entry) }
    }
}
