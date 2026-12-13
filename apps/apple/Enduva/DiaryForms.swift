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
    @State private var started = false

    /// A portion of a dish (task 3.9): only its meal changes here; its share is changed by deleting and logging again.
    private var isDish: Bool { entry.payload.dishId != nil }
    private var isQuickAdd: Bool { entry.payload.amount == nil && !isDish }

    var body: some View {
        NavigationStack {
            Form {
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
                            Text("nutrition.kcal \(NutritionFormat.kcal(entry.payload.nutrients.energyKcal))")
                        }
                    } footer: {
                        Text("dish.entry.footer")
                    }
                    .fjordCard()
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
            .onAppear(perform: start)
        }
        .fjordDefaults()
    }

    private var hasInput: Bool {
        isDish ? false : isQuickAdd ? macros.energyKcal != nil || !name.isEmpty : amount != nil
    }

    /// Within the API's bounds, so the change syncs (`DiaryLimits`).
    private var isValid: Bool {
        if isDish { return true }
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
        let saved: Bool
        if isDish {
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

/// Energy and macros typed in by hand.
struct MacroFields: Equatable {
    var energyKcal: Double?
    var protein: Double?
    var carbohydrate: Double?
    var fat: Double?

    init() {}

    init(_ nutrients: DiaryNutrients) {
        energyKcal = nutrients.energyKcal
        protein = nutrients.protein
        carbohydrate = nutrients.carbohydrate
        fat = nutrients.fat
    }

    /// Energy is given, the values and the optional label are within the API's bounds.
    func isValid(label: String) -> Bool {
        let label = label.trimmingCharacters(in: .whitespacesAndNewlines)
        return energyKcal != nil && DiaryLimits.isValid(nutrients())
            && DiaryLimits.isText(label.isEmpty ? nil : label, max: DiaryLimits.nameLength)
    }

    /// The typed values over `base`, whose other nutrients stay as they are.
    func nutrients(keeping base: DiaryNutrients = DiaryNutrients()) -> DiaryNutrients {
        var nutrients = base
        nutrients.energyKcal = energyKcal
        nutrients.protein = protein
        nutrients.carbohydrate = carbohydrate
        nutrients.fat = fat
        return nutrients
    }
}

struct MacroFieldsView: View {
    @Binding var fields: MacroFields

    var body: some View {
        NumberField(
            title: "nutrition.energy", value: $fields.energyKcal, unit: "kcal", identifier: "nutrition.kcalField")
        NumberField(title: "nutrition.protein", value: $fields.protein, unit: "g", identifier: "nutrition.proteinField")
        NumberField(
            title: "nutrition.carbs", value: $fields.carbohydrate, unit: "g", identifier: "nutrition.carbsField")
        NumberField(title: "nutrition.fat", value: $fields.fat, unit: "g", identifier: "nutrition.fatField")
    }
}

/// Logs nutrients without a food, e.g. a restaurant meal.
struct QuickAddView: View {
    let model: NutritionModel
    @State var meal: DiaryMeal
    let done: () -> Void

    @State private var name = ""
    @State private var macros = MacroFields()

    init(model: NutritionModel, meal: DiaryMeal, done: @escaping () -> Void) {
        self.model = model
        _meal = State(initialValue: meal)
        self.done = done
    }

    var body: some View {
        Form {
            Section {
                TextField("nutrition.quickAdd.name", text: $name).accessibilityIdentifier("nutrition.quickAdd.name")
                MacroFieldsView(fields: $macros)
                Picker("nutrition.meal", selection: $meal) {
                    ForEach(NutritionFormat.meals, id: \.self) { Text(NutritionFormat.meal($0)).tag($0) }
                }
            }
            .fjordCard()
            if (macros.energyKcal != nil || !name.isEmpty) && !macros.isValid(label: name) { LimitsHint() }
            Section {
                Button("nutrition.add") {
                    Task {
                        let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
                        if await model.quickAdd(
                            name: label.isEmpty ? nil : label, nutrients: macros.nutrients(), meal: meal)
                        {
                            done()
                        }
                    }
                }
                .disabled(!macros.isValid(label: name)).accessibilityIdentifier("nutrition.quickAdd.add")
            }
            .fjordCard()
        }
        .fjordList()
        .navigationTitle(Text("nutrition.quickAdd"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Creates or edits a custom food with its values per 100 g or ml and an optional serving. A sheet.
struct CustomFoodForm: View {
    let model: NutritionModel
    let existing: SyncItem<CustomFoodData>?
    /// The barcode a scan didn't find, shown while the user copies the package's values.
    var barcode: String?

    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var brand = ""
    @State private var basis = AmountUnit.g
    @State private var macros = MacroFields()
    @State private var sugar: Double?
    @State private var fibre: Double?
    @State private var salt: Double?
    @State private var servingUnit: ServingUnit?
    @State private var servingGrams: Double?
    @State private var started = false

    var body: some View {
        NavigationStack {
            Form {
                if let barcode {
                    Section {
                        LabeledContent("nutrition.barcode") {
                            Text(verbatim: barcode).accessibilityIdentifier("nutrition.custom.barcode")
                        }
                    } footer: {
                        Text("nutrition.barcode.customHint")
                    }
                    .fjordCard()
                }
                Section {
                    TextField("nutrition.custom.name", text: $name).accessibilityIdentifier("nutrition.custom.name")
                    TextField("nutrition.custom.brand", text: $brand)
                    Picker("nutrition.custom.basis", selection: $basis) {
                        Text(verbatim: "100 g").tag(AmountUnit.g)
                        Text(verbatim: "100 ml").tag(AmountUnit.ml)
                    }
                    .pickerStyle(.segmented)
                }
                .fjordCard()
                Section("nutrition.custom.per100 \(NutritionFormat.unit(basis))") {
                    MacroFieldsView(fields: $macros)
                    NumberField(title: "nutrition.sugar", value: $sugar, unit: "g")
                    NumberField(title: "nutrition.fibre", value: $fibre, unit: "g")
                    NumberField(title: "nutrition.salt", value: $salt, unit: "g")
                }
                .fjordCard()
                Section("nutrition.custom.serving") {
                    Picker("nutrition.unit", selection: $servingUnit) {
                        Text("nutrition.custom.noServing").tag(ServingUnit?.none)
                        ForEach(ServingUnit.allCases, id: \.self) {
                            Text(NutritionFormat.serving($0)).tag(ServingUnit?.some($0))
                        }
                    }
                    if servingUnit != nil {
                        NumberField(
                            title: "nutrition.custom.servingAmount", value: $servingGrams,
                            unit: NutritionFormat.unit(basis))
                    }
                }
                .fjordCard()
            }
            .safeAreaInset(edge: .bottom) {
                if !name.isEmpty && food == nil { LimitsHint().padding(16).background(Palette.background) }
            }
            .fjordList()
            .navigationTitle(Text(existing == nil ? "nutrition.custom.new" : "nutrition.custom.edit"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("nutrition.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("nutrition.save") {
                        Task {
                            if let food, await model.saveCustomFood(existing?.id, food) { dismiss() }
                        }
                    }
                    .disabled(food == nil).accessibilityIdentifier("nutrition.custom.save")
                }
            }
            .onAppear(perform: start)
        }
        .fjordDefaults()
    }

    /// The form as a payload; nil while it lacks a name or a valid serving, or is outside the API's bounds.
    private var food: CustomFoodData? {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let brand = brand.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return nil }
        var servings: [CustomFoodServing]?
        if let servingUnit {
            guard let servingGrams, servingGrams > 0 else { return nil }
            servings = [CustomFoodServing(unit: servingUnit, grams: servingGrams)]
        }
        var nutrients = macros.nutrients(keeping: existing?.payload.nutrients ?? DiaryNutrients())
        (nutrients.sugar, nutrients.fibre, nutrients.salt) = (sugar, fibre, salt)
        let food = CustomFoodData(
            name: name, brand: brand.isEmpty ? nil : brand, basis: basis, nutrients: nutrients, servings: servings,
            origin: existing?.payload.origin ?? .manual)
        return DiaryLimits.isValid(food) ? food : nil
    }

    private func start() {
        guard !started, let food = existing?.payload else { return }
        started = true
        name = food.name
        brand = food.brand ?? ""
        basis = food.basis
        macros = MacroFields(food.nutrients)
        (sugar, fibre, salt) = (food.nutrients.sugar, food.nutrients.fibre, food.nutrients.salt)
        servingUnit = food.servings?.first?.unit
        servingGrams = food.servings?.first?.grams
    }
}

/// Logs today's weight (a manual body metric). A sheet.
struct WeightSheet: View {
    let model: NutritionModel

    @Environment(\.dismiss) private var dismiss
    @State private var kg: Double?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    NumberField(title: "nutrition.weight", value: $kg, unit: "kg", identifier: "nutrition.weight.field")
                } footer: {
                    if let kg, !DiaryLimits.isWeight(kg) {
                        Text("nutrition.limits.weight").foregroundStyle(Palette.danger)
                    } else {
                        Text("nutrition.weight.footer")
                    }
                }
                .fjordCard()
            }
            .fjordList()
            .navigationTitle(Text("nutrition.weight.log"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("nutrition.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("nutrition.save") {
                        Task {
                            if let kg, await model.logWeight(kg: kg) { dismiss() }
                        }
                    }
                    .disabled(!DiaryLimits.isWeight(kg ?? 0)).accessibilityIdentifier("nutrition.weight.save")
                }
            }
        }
        .fjordDefaults()
        .presentationDetents([.medium])
    }
}

/// What to fix when a value is outside the API's bounds (`DiaryLimits`); the save stays disabled meanwhile.
struct LimitsHint: View {
    var body: some View {
        Text("nutrition.limits").font(.footnote).foregroundStyle(Palette.danger)
            .accessibilityIdentifier("nutrition.limits")
    }
}
