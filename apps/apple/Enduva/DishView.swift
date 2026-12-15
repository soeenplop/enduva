import EnduvaKit
import SwiftUI

/// A cooked dish: log a portion (a share, servings or grams) or the rest to a meal, adjust its ingredients and yield,
/// write the adjustment back to its recipe or save it as a new one, or mark it as finished. Works offline: the
/// remainder comes from the diary on this device (task 3.9).
struct DishView: View {
    let model: NutritionModel
    let dishId: UUID
    @State var meal: DiaryMeal
    let done: () -> Void

    @State private var state: DishState?
    @State private var loaded = false
    @State private var draft = DishDraft()
    @State private var mode = DishPortionMode.fraction
    @State private var value: Double? = 50
    @State private var saving = false
    @State private var naming = false
    @State private var newName = ""

    init(model: NutritionModel, dishId: UUID, meal: DiaryMeal, done: @escaping () -> Void) {
        self.model = model
        self.dishId = dishId
        _meal = State(initialValue: meal)
        self.done = done
    }

    var body: some View {
        Form {
            if let state {
                content(state)
            } else if loaded {
                Text("dish.unavailable").foregroundStyle(Palette.muted)
            } else {
                ProgressView()
            }
        }
        .fjordList()
        .navigationTitle(Text(verbatim: state?.item.payload.name ?? ""))
        .navigationBarTitleDisplayMode(.inline)
        .task { await reload() }
        .keepsDishDraft(
            $draft, initial: state.map { DishDraft($0.item.payload) }, target: .dish(dishId), in: model.drafts
        )
        .alert("dish.saveAsRecipe", isPresented: $naming) {
            TextField("recipe.name", text: $newName).accessibilityIdentifier("dish.newRecipeName")
            Button("nutrition.cancel", role: .cancel) {}
            Button("nutrition.save") { Task { await saveAsNewRecipe() } }
        }
    }

    @ViewBuilder private func content(_ state: DishState) -> some View {
        portionSections(state)
        adjustSections
        actionSection(state)
    }

    @ViewBuilder private func portionSections(_ state: DishState) -> some View {
        Section {
            LabeledContent("dish.remaining") {
                Text(verbatim: NutritionFormat.share(state.remaining)).accessibilityIdentifier("dish.remaining")
            }
            if state.hasLeftover {
                Picker("dish.mode", selection: $mode) {
                    Text("dish.mode.share").tag(DishPortionMode.fraction)
                    if draft.servings != nil { Text("dish.mode.servings").tag(DishPortionMode.servings) }
                    Text("dish.mode.grams").tag(DishPortionMode.grams)
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("dish.mode")
                .onChange(of: mode) { _, new in value = Self.defaultValue(new) }
                if mode == .fraction {
                    HStack(spacing: 8) {
                        ForEach([25.0, 33.33, 50, 100], id: \.self) { percent in quickShare(percent) }
                    }
                }
                NumberField(title: valueTitle, value: $value, unit: valueUnit, identifier: "dish.value")
                Picker("nutrition.meal", selection: $meal) {
                    ForEach(NutritionFormat.meals, id: \.self) { Text(NutritionFormat.meal($0)).tag($0) }
                }
            }
        }
        .fjordCard()
        if state.hasLeftover {
            Section {
                NutrientPreview(nutrients: preview?.nutrients)
                if let grams = preview?.grams {
                    LabeledContent("nutrition.amount") { Text(verbatim: "\(NutritionFormat.amount(grams)) g") }
                }
            }
            .fjordCard()
            if value != nil && fraction != nil && !fits(state) { Text("dish.exceeds").foregroundStyle(Palette.muted) }
            Section {
                Button("dish.log") { Task { await log() } }
                    .disabled(saving || !fits(state) || draftDish == nil).accessibilityIdentifier("dish.log")
                Button("dish.logRest \(NutritionFormat.share(state.remaining))") { Task { await logRest() } }
                    .disabled(saving || draftDish == nil).accessibilityIdentifier("dish.logRest")
            }
            .fjordCard()
        }
    }

    @ViewBuilder private var adjustSections: some View {
        Section {
            YieldFields(servings: $draft.servings, totalGrams: $draft.totalGrams)
        } header: {
            Text("dish.adjust")
        } footer: {
            Text("dish.adjust.footer")
        }
        .fjordCard()
        Section("recipe.ingredients") { IngredientEditor(model: model, ingredients: $draft.ingredients) }.fjordCard()
        Section { DishNutrientSummary(draft: draft) }.fjordCard()
        if draftDish == nil { LimitsHint() }
    }

    private func actionSection(_ state: DishState) -> some View {
        let dish = state.item.payload
        return Section {
            if isDirty {
                Button("dish.save") { Task { _ = await saveDraft() } }
                    .disabled(saving || draftDish == nil).accessibilityIdentifier("dish.save")
            }
            if hasRecipe(dish) {
                Button("dish.updateRecipe") { Task { await updateRecipe() } }
                    .disabled(saving || draftDish == nil).accessibilityIdentifier("dish.updateRecipe")
            }
            Button("dish.saveAsRecipe") {
                newName = dish.name
                naming = true
            }
            .disabled(saving || draftDish == nil).accessibilityIdentifier("dish.saveAsRecipe")
            if state.hasLeftover {
                Button("dish.finish", role: .destructive) { Task { await finish() } }
                    .disabled(saving).accessibilityIdentifier("dish.finish")
            }
        }
        .fjordCard()
    }

    private func quickShare(_ percent: Double) -> some View {
        let selected = value.map { abs($0 - percent) < 0.01 } ?? false
        let label = percent == 100 ? "1" : percent == 50 ? "½" : percent == 25 ? "¼" : "⅓"
        let button = Button {
            value = percent
        } label: {
            Text(verbatim: label).frame(maxWidth: .infinity, minHeight: 30)
        }
        .accessibilityIdentifier("dish.quick.\(Int(percent))")
        .accessibilityAddTraits(selected ? .isSelected : [])
        return Group {
            if selected { button.buttonStyle(.borderedProminent) } else { button.buttonStyle(.bordered) }
        }
    }

    private var valueTitle: LocalizedStringKey {
        switch mode {
        case .fraction: "dish.value.share"
        case .servings: "recipe.servings"
        case .grams: "dish.value.grams"
        }
    }

    private var valueUnit: String? {
        switch mode {
        case .fraction: "%"
        case .servings: nil
        case .grams: "g"
        }
    }

    private static func defaultValue(_ mode: DishPortionMode) -> Double {
        switch mode {
        case .fraction: 50
        case .servings: 1
        case .grams: 300
        }
    }

    /// The dish as adjusted here; nil while the draft is outside the bounds.
    private var draftDish: DishData? {
        guard let dish = state?.item.payload else { return nil }
        return draft.dish(recipeId: dish.recipeId, cookedOn: dish.cookedOn, finished: dish.finished ?? false)
    }

    /// The ingredients or yield were changed here and not saved yet.
    private var isDirty: Bool { state.map { DishDraft($0.item.payload) != draft } ?? false }

    private func hasRecipe(_ dish: DishData) -> Bool {
        guard let id = dish.recipeId.flatMap(UUID.init(uuidString:)) else { return false }
        return model.recipes.contains { $0.id == id }
    }

    /// The share the typed portion stands for, computed on the adjusted dish.
    private var fraction: Double? {
        guard let value, let draftDish else { return nil }
        return DishMath.fraction(draftDish, mode.portion(value))
    }

    /// What logging it adds: within rounding of the remainder, exactly the remainder (`DishMath.shareToLog`).
    private var preview: DishPortionAmount? {
        guard let fraction, let draftDish, let state else { return nil }
        return DishMath.amount(
            draftDish, fraction: DishMath.shareToLog(fraction, remaining: state.remaining) ?? fraction)
    }

    private func fits(_ state: DishState) -> Bool {
        guard let fraction else { return false }
        return DishMath.shareToLog(fraction, remaining: state.remaining) != nil
    }

    private func reload() async {
        let read = await model.dish(dishId)
        if let read, state?.item.version != read.item.version { draft = DishDraft(read.item.payload) }
        state = read
        loaded = true
        if draft.servings == nil && mode == .servings { mode = .fraction }
    }

    /// Saves an adjustment first, so the portion is computed from the dish as it was eaten.
    private func saveDraft() async -> Bool {
        guard let draftDish else { return false }
        guard isDirty else { return true }
        saving = true
        defer { saving = false }
        let saved = await model.saveDish(dishId, draftDish)
        await reload()
        return saved
    }

    private func log() async {
        guard let value, await saveDraft() else { return }
        saving = true
        defer { saving = false }
        if await model.logPortion(dishId, mode.portion(value), meal: meal) { done() }
    }

    private func logRest() async {
        guard await saveDraft() else { return }
        saving = true
        defer { saving = false }
        if await model.logRest(dishId, meal: meal) { done() }
    }

    private func updateRecipe() async {
        guard await saveDraft() else { return }
        _ = await model.updateRecipe(fromDish: dishId)
    }

    private func saveAsNewRecipe() async {
        let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, await saveDraft() else { return }
        _ = await model.saveDishAsNewRecipe(dishId, name: name)
        await reload()
    }

    private func finish() async {
        guard await model.finishDish(dishId) else { return }
        model.drafts.clear(.dish(dishId))
        done()
    }
}
