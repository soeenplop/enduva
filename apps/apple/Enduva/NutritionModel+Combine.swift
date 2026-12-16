import EnduvaKit
import Foundation

/// Combining logged foods into a dish afterwards (#675), apart from `NutritionModel` to keep it short.
extension NutritionModel {
    /// The day's entries that can become a dish's ingredients, in the diary's order (by meal, then logged).
    var combinableEntries: [SyncItem<DiaryEntryData>] {
        NutritionFormat.meals.flatMap { day.entries(of: $0) }.filter { DishCombine.isCombinable($0.payload) }
    }

    /// A name for the dish: the AI's suggestion (or the server's plain one) while online, else the first food names.
    func suggestDishTitle(for entries: [SyncItem<DiaryEntryData>]) async -> String {
        let names = entries.compactMap(\.payload.name)
        if let title = await remote.dishTitle(names: names)?.trimmingCharacters(in: .whitespacesAndNewlines),
            !title.isEmpty
        {
            return title
        }
        return DishCombine.fallbackTitle(names)
    }

    /// Replaces the entries with one entry of a new dish in `meal`; false when the store refused it.
    func combine(_ entries: [SyncItem<DiaryEntryData>], name: String, meal: DiaryMeal) async -> Bool {
        await change { try await $0.combine(entries, name: name, meal: meal) }
    }
}
