import EnduvaKit
import SwiftUI

/// Adds food to a meal: the catalog search while online, and the favourites, recents and custom foods this device has,
/// which work offline. Also quick-add and a new custom food. A sheet with its own `NavigationStack`.
struct FoodPickerView: View {
    let model: NutritionModel
    let meal: DiaryMeal

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    /// The catalog's matches for `query`; nil while offline.
    @State private var results: [FoodSummary]? = []
    @State private var creating = false
    @State private var editingCustom: SyncItem<CustomFoodData>?
    @State private var scanning = false
    /// The barcode just scanned; its lookup is pushed.
    @State private var scanned: String?
    @State private var creatingRecipe = false
    @State private var editingRecipe: SyncItem<RecipeData>?
    @State private var creatingDish = false
    /// A dish just created without a recipe; it is pushed to log from.
    @State private var createdDish: UUID?

    var body: some View {
        NavigationStack {
            List {
                if !trimmed.isEmpty { searchSection }
                DishDraftSection(drafts: model.drafts, recipes: model.recipes, dishes: model.leftovers) { target in
                    switch target {
                    case .newRecipe: creatingRecipe = true
                    case .recipe(let id): editingRecipe = model.recipes.first { $0.id == id }
                    case .newDish: creatingDish = true
                    case .dish(let id): createdDish = id
                    }
                }
                leftoversSection
                if !favourites.isEmpty {
                    Section("nutrition.favourites") {
                        ForEach(favourites) { favourite in
                            link(
                                name: favourite.payload.name, detail: nil, source: favourite.payload.foodSource,
                                ref: favourite.payload.foodRef, local: nil)
                        }
                    }
                    .fjordCard()
                }
                if !recents.isEmpty {
                    Section("nutrition.recents") {
                        ForEach(recents) { food in
                            link(name: food.name, detail: nil, source: food.source, ref: food.ref, local: food)
                        }
                    }
                    .fjordCard()
                }
                customSection
                recipesSection
                Section {
                    Button {
                        scanning = true
                    } label: {
                        Label("nutrition.barcode.scan", systemImage: "barcode.viewfinder")
                    }
                    .accessibilityIdentifier("nutrition.barcode.scan")
                    NavigationLink {
                        QuickAddView(model: model, meal: meal, done: { dismiss() })
                    } label: {
                        Label("nutrition.quickAdd", systemImage: "bolt")
                    }
                    .accessibilityIdentifier("nutrition.quickAdd.open")
                    Button {
                        creating = true
                    } label: {
                        Label("nutrition.custom.new", systemImage: "square.and.pencil")
                    }
                    .accessibilityIdentifier("nutrition.custom.new")
                    Button {
                        creatingRecipe = true
                    } label: {
                        Label("recipe.new", systemImage: "book")
                    }
                    .accessibilityIdentifier("recipe.new")
                    Button {
                        creatingDish = true
                    } label: {
                        Label("dish.new", systemImage: "frying.pan")
                    }
                    .accessibilityIdentifier("dish.new")
                }
                .fjordCard()
            }
            .fjordList()
            .searchable(text: $query, prompt: Text("nutrition.search.prompt"))
            .task(id: trimmed) { await search() }
            .navigationTitle(Text(NutritionFormat.meal(meal)))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("nutrition.cancel") { dismiss() } }
            }
            .sheet(isPresented: $creating) { CustomFoodForm(model: model, existing: nil) }
            .sheet(item: $editingCustom) { food in CustomFoodForm(model: model, existing: food) }
            .sheet(isPresented: $scanning) {
                BarcodeScannerSheet { code in
                    scanning = false
                    scanned = code
                }
            }
            .navigationDestination(item: $scanned) { code in
                BarcodeFoodView(model: model, barcode: code) { food in
                    AmountView(
                        model: model, meal: meal, source: food.source, ref: food.ref, local: food, via: .barcode,
                        done: { dismiss() })
                }
            }
            .sheet(isPresented: $creatingRecipe) { RecipeForm(model: model, target: .recipe(nil)) }
            .sheet(item: $editingRecipe) { recipe in RecipeForm(model: model, target: .recipe(recipe)) }
            .sheet(isPresented: $creatingDish) {
                RecipeForm(model: model, target: .dish(created: { createdDish = $0 }))
            }
            .navigationDestination(item: $createdDish) { id in
                DishView(model: model, dishId: id, meal: meal, done: { dismiss() })
            }
        }
        .fjordDefaults()
    }

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func matches(_ name: String) -> Bool { trimmed.isEmpty || name.localizedStandardContains(trimmed) }

    private var favourites: [SyncItem<FavouriteFoodData>] { model.favourites.filter { matches($0.payload.name) } }
    private var recents: [LoggableFood] { model.recents.filter { matches($0.name) } }
    private var customFoods: [SyncItem<CustomFoodData>] { model.customFoods.filter { matches($0.payload.name) } }
    private var recipes: [SyncItem<RecipeData>] { model.recipes.filter { matches($0.payload.name) } }
    private var leftovers: [DishState] { model.leftovers.filter { matches($0.item.payload.name) } }

    /// Dishes with something left, e.g. yesterday's chili: logged from here on another day.
    @ViewBuilder private var leftoversSection: some View {
        if !leftovers.isEmpty {
            Section("dish.leftovers") {
                ForEach(leftovers) { dish in
                    NavigationLink {
                        DishView(model: model, dishId: dish.id, meal: meal, done: { dismiss() })
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: dish.item.payload.name).foregroundStyle(Palette.text)
                            Text(
                                "dish.leftover.detail \(NutritionFormat.share(dish.remaining)) \(NutritionFormat.day(dish.item.payload.cookedOn))"
                            )
                            .font(.caption).foregroundStyle(Palette.muted)
                        }
                    }
                    .accessibilityIdentifier("dish.leftover")
                }
            }
            .fjordCard()
        }
    }

    @ViewBuilder private var recipesSection: some View {
        if !recipes.isEmpty {
            Section("recipe.list") {
                ForEach(recipes) { recipe in
                    NavigationLink {
                        RecipeDetailView(model: model, recipeId: recipe.id, meal: meal, done: { dismiss() })
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: recipe.payload.name).foregroundStyle(Palette.text)
                            Text(
                                "nutrition.kcal \(NutritionFormat.kcal(DishMath.nutrients(recipe.payload).energyKcal))"
                            )
                            .font(.caption).foregroundStyle(Palette.muted)
                        }
                    }
                    .accessibilityIdentifier("recipe.row")
                    .swipeActions {
                        Button("nutrition.delete", role: .destructive) {
                            Task { await model.deleteRecipe(recipe.id) }
                        }
                        Button("nutrition.edit") { editingRecipe = recipe }
                    }
                }
            }
            .fjordCard()
        }
    }

    @ViewBuilder private var searchSection: some View {
        Section("nutrition.search.results") {
            if let results {
                if results.isEmpty {
                    Text("nutrition.search.empty").foregroundStyle(Palette.muted)
                }
                ForEach(results, id: \.ref) { food in
                    link(
                        name: food.name,
                        detail: [
                            food.brand ?? (food.source == .bls ? "BLS" : "Open Food Facts"), food.quantity,
                            food.energyKcal.map {
                                "\(NutritionFormat.kcal($0)) kcal / 100 \(food.basis == .ml ? "ml" : "g")"
                            },
                        ].compactMap { $0 }.joined(separator: " · "),
                        source: food.source == .bls ? .bls : .off, ref: food.ref, local: nil, imageUrl: food.imageUrl,
                        designation: food.designation)
                }
                if results.contains(where: { $0.imageUrl != nil }) {
                    Text(verbatim: "© Open Food Facts · CC BY-SA 3.0").font(.caption2)
                }
            } else {
                Text("nutrition.search.offline").foregroundStyle(Palette.muted)
                    .accessibilityIdentifier("nutrition.search.offline")
            }
        }
        .fjordCard()
    }

    @ViewBuilder private var customSection: some View {
        if !customFoods.isEmpty {
            Section("nutrition.custom") {
                ForEach(customFoods) { food in
                    link(
                        name: food.payload.name,
                        detail: [food.payload.brand, "100 " + NutritionFormat.unit(food.payload.basis)].compactMap {
                            $0
                        }.joined(separator: " · "), source: .custom, ref: food.id.uuidString,
                        local: LoggableFood(custom: food.id, food.payload)
                    )
                    .swipeActions {
                        Button("nutrition.delete", role: .destructive) {
                            Task { await model.deleteCustomFood(food.id) }
                        }
                        Button("nutrition.edit") { editingCustom = food }
                    }
                }
            }
            .fjordCard()
        }
    }

    private func link(
        name: String, detail: String?, source: DiaryFoodSource, ref: String, local: LoggableFood?,
        imageUrl: String? = nil, designation: String? = nil
    )
        -> some View
    {
        NavigationLink {
            AmountView(model: model, meal: meal, source: source, ref: ref, local: local, done: { dismiss() })
        } label: {
            FoodPicture(name: name, imageUrl: imageUrl ?? local?.imageUrl)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: name).foregroundStyle(Palette.text)
                if let designation { Text(verbatim: designation).font(.subheadline) }
                if let detail { Text(verbatim: detail).font(.caption).foregroundStyle(Palette.muted) }
            }
        }
        .accessibilityIdentifier("nutrition.food")
    }

    private func search() async {
        guard !trimmed.isEmpty else {
            results = []
            return
        }
        // Waits for typing to pause; a newer query cancels this one.
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        let found = await model.search(trimmed)
        guard !Task.isCancelled else { return }
        results = found
    }
}

/// Chooses the amount of one food, in grams (or ml) or as a count of one of its servings, and logs it.
struct AmountView: View {
    let model: NutritionModel
    @State var meal: DiaryMeal
    let source: DiaryFoodSource
    let ref: String
    /// What this device already knows of the food; the catalog's version replaces it once read.
    let local: LoggableFood?
    /// How the food was found: `.barcode` after a scan.
    var via: DiaryEntrySource = .manual
    let done: () -> Void

    @State private var food: LoggableFood?
    @State private var loaded = false
    @State private var unit: ServingUnit?
    @State private var amount: Double? = 100
    @State private var saving = false

    var body: some View {
        Form {
            if let food {
                Section {
                    FoodIdentity(food: food)
                    PortionPicker(food: food, unit: $unit, amount: $amount)
                    Picker("nutrition.meal", selection: $meal) {
                        ForEach(NutritionFormat.meals, id: \.self) { Text(NutritionFormat.meal($0)).tag($0) }
                    }
                }
                .fjordCard()
                Section { NutrientPreview(nutrients: snapshot(food)) }.fjordCard()
                if amount != nil && !isValid(food) { LimitsHint() }
                Section {
                    Button("nutrition.add") { Task { await add(food) } }
                        .disabled(!isValid(food) || saving).accessibilityIdentifier("nutrition.amount.add")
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
        .scrollDismissesKeyboard(.interactively)
        .toolbar {
            if let food {
                // The form's Add button sits below the keyboard while the amount is typed.
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("nutrition.add") { Task { await add(food) } }
                        .fontWeight(.semibold)
                        .disabled(!isValid(food) || saving).accessibilityIdentifier("nutrition.amount.add.keyboard")
                }
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        Task { await model.toggleFavourite(food) }
                    } label: {
                        Label(
                            "nutrition.favourite",
                            systemImage: model.isFavourite(food) ? "star.fill" : "star")
                    }
                    .accessibilityIdentifier("nutrition.favourite")
                }
            }
        }
        .task {
            guard !loaded else { return }
            let resolved = local?.source == .custom ? local : (await model.food(source: source, ref: ref) ?? local)
            if let resolved {
                let last = await model.lastLoggedEntry(source: resolved.source, ref: resolved.ref)
                switch Portion.default(for: resolved, lastLogged: last) {
                case .base(let value):
                    unit = nil
                    amount = value
                case .serving(let servingUnit, let count):
                    unit = servingUnit
                    amount = count
                }
            }
            food = resolved
            loaded = true
        }
    }

    private func portion() -> Portion? {
        guard let amount, amount > 0 else { return nil }
        return unit.map { .serving($0, count: amount) } ?? .base(amount)
    }

    /// Within the API's bounds, so the entry syncs (`DiaryLimits`).
    private func isValid(_ food: LoggableFood) -> Bool { portion().map { DiaryLimits.isValid($0, of: food) } ?? false }

    private func snapshot(_ food: LoggableFood) -> DiaryNutrients? {
        guard let grams = portion()?.amount(of: food), grams > 0 else { return nil }
        return DiaryMath.snapshot(per100: food.nutrients, amount: grams)
    }

    private func add(_ food: LoggableFood) async {
        guard let portion = portion() else { return }
        saving = true
        if await model.log(food, portion, meal: meal, via: via) { done() }
        saving = false
    }
}
