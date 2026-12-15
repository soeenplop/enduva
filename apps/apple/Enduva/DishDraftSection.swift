import EnduvaKit
import SwiftUI

/// The recipe or dish left unsaved on this device (#663), where dishes are created: continue it or discard it.
struct DishDraftSection: View {
    let drafts: DishDraftStore
    let recipes: [SyncItem<RecipeData>]
    let dishes: [DishState]
    /// Opens the form for the draft's target; it restores the draft.
    let resume: (SavedDishDraft.Target) -> Void

    var body: some View {
        if let draft = drafts.draft, isAvailable(draft.target) {
            Section {
                Button {
                    resume(draft.target)
                } label: {
                    LabeledContent {
                        Text(verbatim: draft.name)
                    } label: {
                        Label("recipe.draft.continue", systemImage: "square.and.pencil")
                    }
                }
                .accessibilityIdentifier("recipe.draft.continue")
                Button("recipe.draft.discard", role: .destructive) { drafts.clear() }
                    .accessibilityIdentifier("recipe.draft.discard")
            }
            .fjordCard()
        }
    }

    /// A draft of a recipe deleted, or a dish finished, meanwhile has nothing to continue.
    private func isAvailable(_ target: SavedDishDraft.Target) -> Bool {
        switch target {
        case .newRecipe, .newDish: true
        case .recipe(let id): recipes.contains { $0.id == id }
        case .dish(let id): dishes.contains { $0.id == id }
        }
    }
}

/// Keeps `draft` on the device while it differs from `initial` (#663), and once `initial` is known (nil while the
/// editor loads), restores the draft kept for `target`.
private struct KeepsDishDraft: ViewModifier {
    let store: DishDraftStore
    let target: SavedDishDraft.Target
    @Binding var draft: DishDraft
    let initial: DishDraft?

    @State private var restored = false

    func body(content: Content) -> some View {
        content
            .onChange(of: initial, initial: true) { _, initial in
                guard initial != nil, !restored else { return }
                restored = true
                if let saved = store.draft, saved.target == target { draft = DishDraft(saved) }
            }
            .onChange(of: draft) { _, new in
                guard restored, let initial else { return }
                if new != initial { store.save(new.saved(target)) } else { store.clear(target) }
            }
    }
}

extension View {
    func keepsDishDraft(
        _ draft: Binding<DishDraft>, initial: DishDraft?, target: SavedDishDraft.Target, in store: DishDraftStore
    ) -> some View {
        modifier(KeepsDishDraft(store: store, target: target, draft: draft, initial: initial))
    }
}
