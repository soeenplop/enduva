import EnduvaKit
import SwiftUI

/// The ingredients of a recipe or dish: each amount can be changed (its snapshot scales along) or removed, and
/// ingredients can be added from the catalog, custom foods or recents. Rows of a `Form` section.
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
                IngredientPicker(model: model) { ingredients.append(IngredientDraft($0)) }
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

/// Picks a food for a recipe: the catalog while online, custom foods and recents offline. A sheet.
struct IngredientPicker: View {
    let model: NutritionModel
    let add: (DishIngredient) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var results: [FoodSummary]? = []

    var body: some View {
        NavigationStack {
            List {
                if !trimmed.isEmpty {
                    Section("nutrition.search.results") {
                        if let results {
                            ForEach(results, id: \.ref) { food in
                                link(
                                    food.name, source: food.source == .bls ? .bls : .off, ref: food.ref, local: nil,
                                    summary: food)
                            }
                            if results.contains(where: { $0.imageUrl != nil }) {
                                Text(verbatim: "© Open Food Facts · CC BY-SA 3.0").font(.caption2)
                            }
                        } else {
                            Text("nutrition.search.offline").foregroundStyle(Palette.muted)
                        }
                    }
                    .fjordCard()
                }
                let custom = model.customFoods.filter { matches($0.payload.name) }
                if !custom.isEmpty {
                    Section("nutrition.custom") {
                        ForEach(custom) { food in
                            link(
                                food.payload.name, source: .custom, ref: food.id.uuidString,
                                local: LoggableFood(custom: food.id, food.payload))
                        }
                    }
                    .fjordCard()
                }
                let recents = model.recents.filter { matches($0.name) }
                if !recents.isEmpty {
                    Section("nutrition.recents") {
                        ForEach(recents) { food in link(food.name, source: food.source, ref: food.ref, local: food) }
                    }
                    .fjordCard()
                }
            }
            .fjordList()
            .searchable(text: $query, prompt: Text("recipe.ingredient.search"))
            .task(id: trimmed) { await search() }
            .navigationTitle(Text("recipe.ingredient.add"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("nutrition.cancel") { dismiss() } }
            }
        }
        .fjordDefaults()
    }

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private func matches(_ name: String) -> Bool { trimmed.isEmpty || name.localizedStandardContains(trimmed) }

    private func link(
        _ name: String, source: DiaryFoodSource, ref: String, local: LoggableFood?, summary: FoodSummary? = nil
    ) -> some View {
        NavigationLink {
            IngredientAmountView(model: model, source: source, ref: ref, local: local) { ingredient in
                add(ingredient)
                dismiss()
            }
        } label: {
            FoodPicture(name: name, imageUrl: summary?.imageUrl ?? local?.imageUrl)
            VStack(alignment: .leading) {
                Text(verbatim: name).foregroundStyle(Palette.text)
                let details = [
                    summary?.designation, summary?.brand ?? local?.brand, summary?.quantity ?? local?.quantity,
                ].compactMap { $0 }
                if !details.isEmpty { Text(verbatim: details.joined(separator: " · ")).font(.caption) }
            }
        }
        .accessibilityIdentifier("recipe.ingredient.food")
    }

    private func search() async {
        guard !trimmed.isEmpty else {
            results = []
            return
        }
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        let found = await model.search(trimmed)
        guard !Task.isCancelled else { return }
        results = found
    }
}

/// The amount of a food to put in a recipe, in grams or ml.
private struct IngredientAmountView: View {
    let model: NutritionModel
    let source: DiaryFoodSource
    let ref: String
    let local: LoggableFood?
    let add: (DishIngredient) -> Void

    @State private var food: LoggableFood?
    @State private var loaded = false
    @State private var amount: Double? = 100

    var body: some View {
        Form {
            if let food {
                FoodIdentity(food: food)
                Section {
                    NumberField(
                        title: "nutrition.amount", value: $amount, unit: NutritionFormat.unit(food.basis),
                        identifier: "recipe.ingredient.newAmount")
                }
                .fjordCard()
                Section { NutrientPreview(nutrients: ingredient(food)?.nutrients) }.fjordCard()
                Section {
                    Button("recipe.ingredient.confirm") {
                        if let ingredient = ingredient(food) { add(ingredient) }
                    }
                    .disabled(ingredient(food) == nil)
                    .accessibilityIdentifier("recipe.ingredient.confirm")
                }
                .fjordCard()
            } else if loaded {
                Text("nutrition.food.unavailable").foregroundStyle(Palette.muted)
            } else {
                ProgressView()
            }
        }
        .fjordList()
        .navigationTitle(Text(verbatim: food?.name ?? local?.name ?? ""))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard !loaded else { return }
            food = local?.source == .custom ? local : (await model.food(source: source, ref: ref) ?? local)
            loaded = true
        }
    }

    private func ingredient(_ food: LoggableFood) -> DishIngredient? {
        guard let amount, DiaryLimits.isAmount(amount) else { return nil }
        let ingredient = DishMath.ingredient(food, amount: amount)
        return DiaryLimits.isValid(ingredient) ? ingredient : nil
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
    @State private var started = false
    @State private var saving = false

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
                ToolbarItem(placement: .cancellationAction) { Button("nutrition.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("nutrition.save") { Task { await save() } }
                        .disabled(!isValid || saving).accessibilityIdentifier("recipe.save")
                }
            }
            .onAppear {
                guard !started else { return }
                started = true
                if case .recipe(let existing?) = target { draft = DishDraft(existing.payload) }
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

    private func save() async {
        saving = true
        defer { saving = false }
        switch target {
        case .recipe(let existing):
            guard let recipe = draft.recipe else { return }
            if await model.saveRecipe(existing?.id, recipe) { dismiss() }
        case .dish(let created):
            guard let dish = draft.dish(recipeId: nil, cookedOn: model.date),
                let id = await model.createDish(dish)
            else { return }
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
