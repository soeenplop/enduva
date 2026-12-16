import Foundation

/// Combining logged foods into a dish afterwards (#675), the same rules as packages/domain → combine.ts: the selected
/// entries become the ingredients of a new dish, which one entry then eats whole in their place, so the day's totals
/// stay the same.
public enum DishCombine {
    /// Fewest entries a combine takes: one food is not a dish.
    public static let minEntries = 2
    /// Most entries a combine takes: a dish's ingredient limit.
    public static let maxEntries = 50
    /// Longest dish name.
    public static let maxTitleLength = 200

    /// Whether the entry can become an ingredient: it has a name and an amount and isn't a portion of a dish.
    public static func isCombinable(_ entry: DiaryEntryData) -> Bool {
        guard entry.dishId == nil, let name = entry.name, !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            let amount = entry.amount, amount > 0, entry.amountUnit != nil
        else { return false }
        return true
    }

    /// The ingredients of the dish the entries make, in their order; nil when there are too few or too many, or one
    /// of them can't be combined.
    public static func ingredients(_ entries: [DiaryEntryData]) -> [DishIngredient]? {
        guard (minEntries...maxEntries).contains(entries.count), entries.allSatisfy(isCombinable) else { return nil }
        return entries.map { entry in
            DishIngredient(
                foodSource: entry.foodSource.flatMap { .init(rawValue: $0.rawValue) },
                foodRef: entry.foodSource == nil ? nil : entry.foodRef,
                name: (entry.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines), amount: entry.amount ?? 0,
                amountUnit: entry.amountUnit == .ml ? .ml : .g, nutrients: entry.nutrients)
        }
    }

    /// The dish's name when the AI can't suggest one: the first two distinct food names and how many more there are,
    /// e.g. "Oats & Milk +2". Empty without names.
    public static func fallbackTitle(_ names: [String]) -> String {
        var distinct: [String] = []
        for raw in names {
            let name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !name.isEmpty, !distinct.contains(where: { $0.lowercased() == name.lowercased() }) else { continue }
            distinct.append(name)
        }
        let head = distinct.prefix(2).joined(separator: " & ")
        let title = distinct.count > 2 ? "\(head) +\(distinct.count - 2)" : head
        guard title.count > maxTitleLength else { return title }
        let cut = String(title.prefix(maxTitleLength - 1))
        return cut.trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }
}

extension Diary {
    /// Combines the entries into a new dish that one entry in `meal` eats whole, in one local write: the dish, the
    /// entries deleted, and the dish's entry, sent with the next sync. Refused (`notFound`) when an entry changed or is
    /// gone since it was shown, and (`invalidAmount`) when they are of different days or can't be combined.
    @discardableResult
    public func combine(_ entries: [SyncItem<DiaryEntryData>], name: String, meal: DiaryMeal) async throws -> UUID {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let date = entries.first?.payload.date, entries.allSatisfy({ $0.payload.date == date }),
            Set(entries.map(\.id)).count == entries.count,
            let ingredients = DishCombine.ingredients(entries.map(\.payload))
        else { throw DiaryError.invalidAmount }
        let dish = DishData(
            recipeId: nil, name: trimmed, ingredients: ingredients, servings: nil, totalGrams: nil, cookedOn: date,
            finished: false)
        guard DiaryLimits.isValid(dish) else { throw DiaryError.invalidAmount }
        let dishId = UUID.v7()
        let entry = Self.dishEntry(dish, id: dishId, fraction: 1, meal: meal, date: date)
        guard DiaryLimits.isValid(entry) else { throw DiaryError.invalidAmount }
        try await engine.combine(entries, dish: dish, dishId: dishId, entry: entry)
        return dishId
    }
}

extension SyncEngine {
    fileprivate func combine(
        _ entries: [SyncItem<DiaryEntryData>], dish: DishData, dishId: UUID, entry: DiaryEntryData
    ) throws {
        try write {
            for shown in entries {
                guard let current = try item(DiaryEntryEntity.self, id: shown.id)?.payload, current == shown.payload
                else { throw DiaryError.notFound }
            }
            // The dish first: its entry links to it, on the server too.
            try stageCreate(DishEntity.key, id: dishId, DishEntity.encode(dish))
            for shown in entries { try stageDelete(DiaryEntryEntity.key, id: shown.id) }
            try stageCreate(DiaryEntryEntity.key, id: .v7(), DiaryEntryEntity.encode(entry))
        }
    }
}
