import EnduvaKit
import SwiftUI

/// The ingredients of a recipe or dish: each amount can be changed (its snapshot scales along) or removed, and
/// ingredients can be added as foods are to the diary (`IngredientPicker`). Rows of a `Form` section.
struct IngredientEditor: View {
    let model: NutritionModel
    @Binding var ingredients: [IngredientDraft]

    @State private var adding = false

    var body: some View {
        ForEach($ingredients) { $draft in
            NumberField(
                title: "nutrition.amount", value: $draft.amount, unit: NutritionFormat.unit(draft.base.amountUnit),
                identifier: "recipe.ingredient.amount", verbatim: draft.base.name)
        }
        .onDelete { ingredients.remove(atOffsets: $0) }
        if ingredients.count < DiaryLimits.recipeIngredients {
            Button {
                adding = true
            } label: {
                Label("recipe.ingredient.add", systemImage: "plus")
            }
            .accessibilityIdentifier("recipe.ingredient.add")
            .sheet(isPresented: $adding) {
                IngredientPicker(model: model, room: DiaryLimits.recipeIngredients - ingredients.count) {
                    ingredients.add($0)
                }
            }
        }
    }
}

/// Servings and cooked weight of a batch, both optional.
struct YieldFields: View {
    @Binding var servings: Double?
    @Binding var totalGrams: Double?

    var body: some View {
        NumberField(title: "recipe.servings", value: $servings, identifier: "recipe.servings")
        NumberField(title: "recipe.totalGrams", value: $totalGrams, unit: "g", identifier: "recipe.totalGrams")
    }
}

/// Energy and macros of a whole batch and, with servings, of one serving.
struct DishNutrientSummary: View {
    let draft: DishDraft

    var body: some View {
        LabeledContent("recipe.nutrients.total") {
            Text("nutrition.kcal \(NutritionFormat.kcal(draft.nutrients.energyKcal))")
                .accessibilityIdentifier("recipe.total.kcal")
        }
        if let serving = draft.perServing {
            LabeledContent("recipe.nutrients.serving") {
                Text("nutrition.kcal \(NutritionFormat.kcal(serving.energyKcal))")
            }
        }
        LabeledContent("nutrition.protein") { Text(verbatim: "\(NutritionFormat.amount(draft.nutrients.protein)) g") }
        LabeledContent("nutrition.carbs") {
            Text(verbatim: "\(NutritionFormat.amount(draft.nutrients.carbohydrate)) g")
        }
        LabeledContent("nutrition.fat") { Text(verbatim: "\(NutritionFormat.amount(draft.nutrients.fat)) g") }
    }
}

/// Creates or edits a recipe, or creates a dish cooked without one (`cookedOn`). A sheet.
struct RecipeForm: View {
    enum Target {
        case recipe(SyncItem<RecipeData>?)
        /// A dish cooked on the day shown, without a recipe; `created` gets its id.
        case dish(created: (UUID) -> Void)
    }

    let model: NutritionModel
    let target: Target

    @Environment(\.dismiss) private var dismiss
    @State private var draft = DishDraft()
    /// The form as it opened; a draft that differs is kept on this device until saved or discarded (#663).
    @State private var initial = DishDraft()
    @State private var started = false
    @State private var saving = false
    @State private var confirmingDiscard = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("recipe.name", text: $draft.name).accessibilityIdentifier("recipe.name")
                    YieldFields(servings: $draft.servings, totalGrams: $draft.totalGrams)
                }
                .fjordCard()
                Section("recipe.ingredients") { IngredientEditor(model: model, ingredients: $draft.ingredients) }
                    .fjordCard()
                if !draft.ingredients.isEmpty {
                    Section { DishNutrientSummary(draft: draft) }.fjordCard()
                }
                if !draft.ingredients.isEmpty && !draft.name.isEmpty && !isValid { LimitsHint() }
            }
            .fjordList()
            .navigationTitle(Text(title))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("nutrition.cancel") { if draft == initial { dismiss() } else { confirmingDiscard = true } }
                        .confirmationDialog("recipe.draft.discard.title", isPresented: $confirmingDiscard) {
                            Button("recipe.draft.discard", role: .destructive) {
                                model.drafts.clear(savedTarget)
                                dismiss()
                            }
                        }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("nutrition.save") { Task { await save() } }
                        .disabled(!isValid || saving).accessibilityIdentifier("recipe.save")
                }
            }
            .onAppear {
                guard !started else { return }
                started = true
                if case .recipe(let existing?) = target { draft = DishDraft(existing.payload) }
                initial = draft
                if let saved = model.drafts.draft, saved.target == savedTarget { draft = DishDraft(saved) }
            }
            .onChange(of: draft) { _, new in
                if new != initial { model.drafts.save(new.saved(savedTarget)) } else { model.drafts.clear(savedTarget) }
            }
        }
        .fjordDefaults()
    }

    private var title: LocalizedStringKey {
        switch target {
        case .recipe(nil): "recipe.new"
        case .recipe: "recipe.edit"
        case .dish: "dish.new"
        }
    }

    private var isValid: Bool { draft.recipe != nil }

    private var savedTarget: SavedDishDraft.Target {
        switch target {
        case .recipe(nil): .newRecipe
        case .recipe(let existing?): .recipe(existing.id)
        case .dish: .newDish
        }
    }

    private func save() async {
        saving = true
        defer { saving = false }
        switch target {
        case .recipe(let existing):
            guard let recipe = draft.recipe else { return }
            guard await model.saveRecipe(existing?.id, recipe) else { return }
            model.drafts.clear(savedTarget)
            dismiss()
        case .dish(let created):
            guard let dish = draft.dish(recipeId: nil, cookedOn: model.date),
                let id = await model.createDish(dish)
            else { return }
            model.drafts.clear(savedTarget)
            dismiss()
            created(id)
        }
    }
}

/// A recipe: its ingredients and nutrients, and cooking it into a dish to log from. Pushed from the food picker.
struct RecipeDetailView: View {
    let model: NutritionModel
    let recipeId: UUID
    let meal: DiaryMeal
    let done: () -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var servings: Double?
    @State private var totalGrams: Double?
    @State private var started = false
    @State private var editing = false
    @State private var cooked: UUID?

    private var recipe: SyncItem<RecipeData>? { model.recipes.first { $0.id == recipeId } }

    var body: some View {
        Form {
            if let recipe {
                Section("recipe.ingredients") {
                    ForEach(Array(recipe.payload.ingredients.enumerated()), id: \.offset) { _, ingredient in
                        LabeledContent {
                            Text(
                                verbatim:
                                    "\(NutritionFormat.amount(ingredient.amount)) \(NutritionFormat.unit(ingredient.amountUnit))"
                            )
                        } label: {
                            Text(verbatim: ingredient.name)
                        }
                    }
                }
                .fjordCard()
                Section { DishNutrientSummary(draft: DishDraft(recipe.payload)) }.fjordCard()
                Section {
                    YieldFields(servings: $servings, totalGrams: $totalGrams)
                    Button("recipe.cook") { Task { await cook() } }
                        .disabled(!isYieldValid).accessibilityIdentifier("recipe.cook")
                } header: {
                    Text("recipe.cook.header")
                } footer: {
                    Text("recipe.cook.footer")
                }
                .fjordCard()
                Section {
                    Button("nutrition.delete", role: .destructive) {
                        Task { if await model.deleteRecipe(recipeId) { dismiss() } }
                    }
                    .accessibilityIdentifier("recipe.delete")
                }
                .fjordCard()
            } else {
                Text("recipe.unavailable").foregroundStyle(Palette.muted)
            }
        }
        .fjordList()
        .navigationTitle(Text(verbatim: recipe?.payload.name ?? ""))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let recipe {
                ToolbarItem(placement: .primaryAction) {
                    Button("nutrition.edit") { editing = true }.accessibilityIdentifier("recipe.edit")
                        .sheet(isPresented: $editing) { RecipeForm(model: model, target: .recipe(recipe)) }
                }
            }
        }
        .navigationDestination(item: $cooked) { id in DishView(model: model, dishId: id, meal: meal, done: done) }
        .onAppear {
            guard !started, let recipe else { return }
            started = true
            servings = recipe.payload.servings
            totalGrams = recipe.payload.totalGrams
        }
    }

    private var isYieldValid: Bool {
        (servings.map(DiaryLimits.isYieldServings) ?? true) && (totalGrams.map(DiaryLimits.isYieldGrams) ?? true)
    }

    private func cook() async {
        cooked = await model.cook(recipeId, servings: servings, totalGrams: totalGrams)
    }
}
