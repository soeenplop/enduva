import EnduvaKit
import SwiftUI

/// The recipe or dish left unsaved on this device (#663), where dishes are created: continue it or discard it.
struct DishDraftSection: View {
    let drafts: DishDraftStore
    let recipes: [SyncItem<RecipeData>]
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

    /// A draft of a recipe deleted meanwhile has nothing to continue.
    private func isAvailable(_ target: SavedDishDraft.Target) -> Bool {
        guard case .recipe(let id) = target else { return true }
        return recipes.contains { $0.id == id }
    }
}
