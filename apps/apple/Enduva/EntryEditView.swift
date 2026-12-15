import EnduvaKit
import SwiftUI

/// Edits or deletes a logged entry: a food's meal and portion, or a quick-add's label and nutrients. A sheet.
struct EntryEditView: View {
    let model: NutritionModel
    let entry: SyncItem<DiaryEntryData>

    @Environment(\.dismiss) private var dismiss
    @State private var meal = DiaryMeal.breakfast
    @State private var unit: ServingUnit?
    @State private var amount: Double?
    @State private var macros = MacroFields()
    @State private var name = ""
    @State private var food: LoggableFood?
    /// The food as the log screen shows it (photo, brand, designation, package size); nil for a quick-add or a dish.
    @State private var identity: LoggableFood?
    @State private var started = false

    @State private var batch: DishState?
    @State private var draft = DishDraft()
    @State private var loadedDish = false
    @State private var saving = false

    private var changedIngredients: Bool {
        guard let batch else { return false }
        return draft.ingredients != DishDraft(batch.item.payload).ingredients
    }

    private var portionEnergy: Double? {
        guard changedIngredients, let fraction = entry.payload.dishFraction else {
            return entry.payload.nutrients.energyKcal
        }
        return DiaryMath.scale(draft.nutrients, by: fraction).energyKcal
    }

    private var isDish: Bool { entry.payload.dishId != nil }
    private var isQuickAdd: Bool { entry.payload.amount == nil && !isDish }

    var body: some View {
        NavigationStack {
            Form {
                if let identity, !isDish {
                    Section { FoodIdentity(food: identity) }.fjordCard().accessibilityIdentifier("nutrition.entry.food")
                }
                if isQuickAdd {
                    Section {
                        TextField("nutrition.quickAdd.name", text: $name).accessibilityIdentifier(
                            "nutrition.quickAdd.name")
                        MacroFieldsView(fields: $macros)
                    }
                    .fjordCard()
                } else if isDish {
                    Section {
                        LabeledContent("nutrition.energy") {
                            Text("nutrition.kcal \(NutritionFormat.kcal(portionEnergy))")
                        }
                    } footer: {
                        if batch != nil { Text("dish.entry.footer") }
                    }
                    .fjordCard()
                    if batch != nil {
                        Section("recipe.ingredients") {
                            IngredientEditor(model: model, ingredients: $draft.ingredients)
                        }.fjordCard()
                    } else if loadedDish {
                        Text("dish.unavailable")
                    } else {
                        ProgressView()
                    }
                } else if let food {
                    Section { PortionPicker(food: food, unit: $unit, amount: $amount) }.fjordCard()
                }
                if hasInput && !isValid { LimitsHint() }
                Section {
                    Picker("nutrition.meal", selection: $meal) {
                        ForEach(NutritionFormat.meals, id: \.self) { Text(NutritionFormat.meal($0)).tag($0) }
                    }
                    .accessibilityIdentifier("nutrition.meal")
                }
                .fjordCard()
                Section {
                    Button("nutrition.delete", role: .destructive) {
                        Task {
                            if await model.delete(entry) { dismiss() }
                        }
                    }
                    .accessibilityIdentifier("nutrition.entry.delete")
                }
                .fjordCard()
            }
            .fjordList()
            .navigationTitle(Text(verbatim: entry.payload.name ?? String(localized: "nutrition.quickAdd")))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("nutrition.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("nutrition.save") { Task { await save() } }
                        .disabled(!isValid).accessibilityIdentifier("nutrition.entry.save")
                }
            }
            .disabled(saving)
            .onAppear(perform: start)
            // The catalog's current photo and details while online; offline what the device knows.
            .task {
                guard let logged = LoggableFood(entry: entry.payload),
                    let fresh = await model.food(source: logged.source, ref: logged.ref)
                else { return }
                identity = fresh
            }
            .task {
                guard !loadedDish, let id = entry.payload.dishId.flatMap(UUID.init(uuidString:)) else { return }
                let result = await model.dish(id)
                guard !Task.isCancelled else { return }
                batch = result
                if let result { draft = DishDraft(result.item.payload) }
                loadedDish = true
            }
        }
        .fjordDefaults()
    }

    private var hasInput: Bool {
        isDish ? false : isQuickAdd ? macros.energyKcal != nil || !name.isEmpty : amount != nil
    }

    /// Within the API's bounds, so the change syncs (`DiaryLimits`).
    private var isValid: Bool {
        if isDish { return !changedIngredients || draft.recipe != nil }
        if isQuickAdd { return macros.isValid(label: name) }
        guard let food, let amount else { return false }
        return DiaryLimits.isValid(unit.map { .serving($0, count: amount) } ?? .base(amount), of: food)
    }

    private func start() {
        guard !started else { return }
        started = true
        let payload = entry.payload
        meal = payload.meal
        name = payload.name ?? ""
        macros = MacroFields(payload.nutrients)
        if identity == nil { identity = model.entryFood(payload) }
        guard let reference = LoggableFood(entry: payload) else { return }
        // The portion as logged; the serving's grams are the ones it had then.
        switch Portion(entry: payload) {
        case .serving(let servingUnit, let count):
            unit = servingUnit
            amount = count
            let grams = (payload.amount ?? 0) / max(count, 0.0001)
            food = LoggableFood(
                source: reference.source, ref: reference.ref, name: reference.name, brand: nil,
                basis: reference.basis, nutrients: reference.nutrients,
                servings: [.init(unit: servingUnit, grams: grams)])
        default:
            amount = payload.amount
            food = reference
        }
    }

    private func save() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        let saved: Bool
        if let batch, changedIngredients, let ingredients = draft.recipe?.ingredients {
            saved = await model.correctIngredients(ingredients, dish: batch, entry: entry, meal: meal)
        } else if isDish {
            saved = await model.edit(entry, meal: meal, portion: nil)
        } else if isQuickAdd {
            let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
            saved = await model.editQuickAdd(
                entry, name: label.isEmpty ? nil : label, nutrients: macros.nutrients(keeping: entry.payload.nutrients),
                meal: meal)
        } else {
            guard let amount, amount > 0 else { return }
            saved = await model.edit(
                entry, meal: meal, portion: unit.map { .serving($0, count: amount) } ?? .base(amount))
        }
        if saved { dismiss() }
    }
}
