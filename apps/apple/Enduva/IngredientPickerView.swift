import EnduvaKit
import SwiftUI

extension EnvironmentValues {
    /// The diary's AI meal recognition, to add ingredients from a photo or a description too (#649); nil without one.
    @Entry var recognitionCenter: RecognitionCenter?
}

/// Picks ingredients for a recipe or dish as foods are picked for the diary (#649): the catalog while online, the
/// favourites, custom foods and recents this device has, a scanned barcode, a new custom food and AI recognition,
/// whose reviewed items are added together. A sheet.
struct IngredientPicker: View {
    let model: NutritionModel
    /// How many more ingredients fit (50 at most).
    let room: Int
    let add: ([DishIngredient]) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.recognitionCenter) private var recognition
    @State private var query = ""
    @State private var results: [FoodSummary]? = []
    @State private var creating = false
    @State private var scanning = false
    /// The barcode just scanned; its lookup is pushed.
    @State private var scanned: String?
    @State private var recognizing = false
    /// The recognition's items were added: the picker closes once its sheet has.
    @State private var recognized = false

    var body: some View {
        NavigationStack {
            List {
                if !trimmed.isEmpty { searchSection }
                let favourites = model.favourites.filter { matches($0.payload.name) }
                if !favourites.isEmpty {
                    Section("nutrition.favourites") {
                        ForEach(favourites) { favourite in
                            link(
                                favourite.payload.name, source: favourite.payload.foodSource,
                                ref: favourite.payload.foodRef, local: nil)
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
                actionsSection
            }
            .fjordList()
            .searchable(text: $query, prompt: Text("recipe.ingredient.search"))
            .task(id: trimmed) { await search() }
            .navigationTitle(Text("recipe.ingredient.add"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("nutrition.cancel") { dismiss() } }
            }
            .sheet(isPresented: $creating) { CustomFoodForm(model: model, existing: nil) }
            .sheet(isPresented: $scanning) {
                BarcodeScannerSheet { code in
                    scanning = false
                    scanned = code
                }
            }
            .navigationDestination(item: $scanned) { code in
                BarcodeFoodView(model: model, barcode: code) { food in
                    IngredientAmountView(model: model, source: food.source, ref: food.ref, local: food) {
                        picked([$0])
                    }
                }
            }
            .sheet(isPresented: $recognizing, onDismiss: closeAfterRecognition) {
                if let recognition {
                    RecognitionSheet(
                        center: recognition, date: model.date, request: nil,
                        destination: .ingredients(room: room) { ingredients in
                            add(ingredients)
                            recognized = true
                        })
                }
            }
        }
        .fjordDefaults()
    }

    /// The diary's other ways to add a food: a barcode, AI recognition (with its consents) and a new custom food.
    private var actionsSection: some View {
        Section {
            Button {
                scanning = true
            } label: {
                Label("nutrition.barcode.scan", systemImage: "barcode.viewfinder")
            }
            .accessibilityIdentifier("recipe.ingredient.scan")
            if recognition != nil {
                Button {
                    recognizing = true
                } label: {
                    Label("recognition.open", systemImage: "sparkles")
                }
                .accessibilityIdentifier("recipe.ingredient.recognize")
            }
            Button {
                creating = true
            } label: {
                Label("nutrition.custom.new", systemImage: "square.and.pencil")
            }
            .accessibilityIdentifier("recipe.ingredient.customNew")
        }
        .fjordCard()
    }

    private var searchSection: some View {
        Section("nutrition.search.results") {
            if let results {
                ForEach(results, id: \.ref) { food in
                    link(food.name, source: food.source == .bls ? .bls : .off, ref: food.ref, local: nil, summary: food)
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

    private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private func matches(_ name: String) -> Bool { trimmed.isEmpty || name.localizedStandardContains(trimmed) }

    /// Closes the picker too once the recognition's items were added.
    private func closeAfterRecognition() {
        if recognized { dismiss() }
    }

    private func picked(_ ingredients: [DishIngredient]) {
        add(ingredients)
        dismiss()
    }

    private func link(
        _ name: String, source: DiaryFoodSource, ref: String, local: LoggableFood?, summary: FoodSummary? = nil
    ) -> some View {
        NavigationLink {
            IngredientAmountView(model: model, source: source, ref: ref, local: local) { picked([$0]) }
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
struct IngredientAmountView: View {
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
