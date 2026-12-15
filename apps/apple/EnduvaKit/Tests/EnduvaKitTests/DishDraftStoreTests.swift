import Foundation
import Testing

@testable import EnduvaKit

/// The unsaved dish draft on this device (#663): kept across launches, restored with its typed amounts, cleared.
@MainActor @Suite struct DishDraftStoreTests {
    let defaults: UserDefaults
    let account = UUID()

    init() {
        let suite = "DishDraftStoreTests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
    }

    let draft = SavedDishDraft(
        target: .newDish, name: "Chili",
        ingredients: [
            .init(
                base: DishIngredient(
                    name: "Beans", amount: 400, amountUnit: .g,
                    nutrients: DiaryNutrients(energyKcal: 360, protein: 24)),
                amount: 250),
            .init(
                base: DishIngredient(
                    name: "Rice", amount: 100, amountUnit: .g, nutrients: DiaryNutrients(energyKcal: 130)),
                amount: nil),
        ],
        servings: 4, totalGrams: nil)

    @Test func keepsTheDraftForTheNextLaunch() {
        DishDraftStore(account: account, defaults: defaults).save(draft)
        let restored = DishDraftStore(account: account, defaults: defaults).draft
        #expect(restored == draft)
        #expect(restored?.ingredients.map(\.amount) == [250, nil])
    }

    @Test func oneDraftReplacesTheLast() {
        let store = DishDraftStore(account: account, defaults: defaults)
        store.save(draft)
        var recipe = draft
        recipe.target = .recipe(UUID())
        store.save(recipe)
        #expect(DishDraftStore(account: account, defaults: defaults).draft == recipe)
    }

    @Test func clearsOnlyTheDraftOfTheGivenTarget() {
        let store = DishDraftStore(account: account, defaults: defaults)
        store.save(draft)
        store.clear(.newRecipe)
        #expect(store.draft == draft)
        store.clear(.newDish)
        #expect(store.draft == nil)
        #expect(DishDraftStore(account: account, defaults: defaults).draft == nil)
        store.save(draft)
        store.clear()
        #expect(DishDraftStore(account: account, defaults: defaults).draft == nil)
    }

    @Test func ignoresAnUnreadableDraft() {
        defaults.set(Data("{".utf8), forKey: DishDraftStore.prefix + account.uuidString)
        #expect(DishDraftStore(account: account, defaults: defaults).draft == nil)
    }

    @Test func keepsEachAccountsDraftApartAndClearsAllOnSignOut() {
        DishDraftStore(account: account, defaults: defaults).save(draft)
        let other = UUID()
        #expect(DishDraftStore(account: other, defaults: defaults).draft == nil)
        var otherDraft = draft
        otherDraft.target = .dish(UUID())
        DishDraftStore(account: other, defaults: defaults).save(otherDraft)
        #expect(DishDraftStore(account: account, defaults: defaults).draft == draft)

        DishDraftStore.clearAll(defaults: defaults)
        #expect(DishDraftStore(account: account, defaults: defaults).draft == nil)
        #expect(DishDraftStore(account: other, defaults: defaults).draft == nil)
    }
}
