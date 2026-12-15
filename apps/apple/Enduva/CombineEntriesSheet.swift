import EnduvaKit
import SwiftUI

/// Adds "Combine into dish" (#675) to the diary's toolbar, with its sheet. A modifier, so `NutritionView` stays short.
struct CombineEntriesAction: ViewModifier {
    let model: NutritionModel
    @State private var combining = false

    func body(content: Content) -> some View {
        content
            .toolbar {
                ToolbarItem(placement: .secondaryAction) {
                    Button {
                        combining = true
                    } label: {
                        Label("combine.open", systemImage: "square.stack.3d.up")
                    }
                    .disabled(model.combinableEntries.count < DishCombine.minEntries)
                    .accessibilityIdentifier("combine.open")
                }
            }
            .sheet(isPresented: $combining) { CombineEntriesSheet(model: model) }
    }
}

/// Step one: pick two or more of the day's logged foods. Step two names the dish (`CombineNameView`).
struct CombineEntriesSheet: View {
    let model: NutritionModel

    @Environment(\.dismiss) private var dismiss
    @State private var selection = Set<UUID>()
    @State private var naming = false

    private var selected: [SyncItem<DiaryEntryData>] { model.combinableEntries.filter { selection.contains($0.id) } }

    var body: some View {
        NavigationStack {
            List(selection: $selection) {
                Section {
                    ForEach(model.combinableEntries) { entry in
                        VStack(alignment: .leading, spacing: 2) {
                            EntryRow(entry: entry.payload, food: model.entryFood(entry.payload))
                            Text(NutritionFormat.meal(entry.payload.meal)).font(.caption)
                                .foregroundStyle(Palette.muted)
                        }
                        .tag(entry.id)
                        .accessibilityIdentifier("combine.entry")
                    }
                } footer: {
                    Text("combine.select.footer")
                }
            }
            .environment(\.editMode, .constant(.active))
            .navigationTitle(Text("combine.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("nutrition.cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("combine.next") { naming = true }
                        .disabled(!(DishCombine.minEntries...DishCombine.maxEntries).contains(selection.count))
                        .accessibilityIdentifier("combine.next")
                }
            }
            .navigationDestination(isPresented: $naming) {
                CombineNameView(model: model, entries: selected) { dismiss() }
            }
        }
        .fjordDefaults()
    }
}

/// Step two: the dish's name, suggested by the AI (or the first food names) and editable, and the meal of the entry
/// that replaces the selected ones. The day's totals stay the same.
struct CombineNameView: View {
    let model: NutritionModel
    let entries: [SyncItem<DiaryEntryData>]
    let done: () -> Void

    @State private var name = ""
    @State private var meal: DiaryMeal
    @State private var suggesting = true
    @State private var saving = false

    init(model: NutritionModel, entries: [SyncItem<DiaryEntryData>], done: @escaping () -> Void) {
        self.model = model
        self.entries = entries
        self.done = done
        _meal = State(initialValue: entries.first?.payload.meal ?? .snack)
    }

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        Form {
            Section {
                HStack {
                    TextField("combine.name", text: $name).accessibilityIdentifier("combine.name")
                    if suggesting { ProgressView().accessibilityIdentifier("combine.suggesting") }
                }
                Picker("combine.meal", selection: $meal) {
                    ForEach(NutritionFormat.meals, id: \.self) { meal in
                        Text(NutritionFormat.meal(meal)).tag(meal)
                    }
                }
            } footer: {
                Text("combine.name.footer")
            }
            .fjordCard()
            Section("combine.foods") {
                ForEach(entries) { entry in EntryRow(entry: entry.payload, food: model.entryFood(entry.payload)) }
                HStack {
                    Text("combine.total")
                    Spacer()
                    Text(
                        "nutrition.kcal \(NutritionFormat.kcal(DiaryMath.total(entries.map(\.payload.nutrients)).energyKcal))"
                    )
                }
                .font(.subheadline)
            }
            .fjordCard()
            if model.failed { NoteBox(text: "combine.failed") }
        }
        .fjordList()
        .navigationTitle(Text("combine.name.title"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("combine.save") {
                    saving = true
                    Task {
                        if await model.combine(entries, name: trimmed, meal: meal) { done() }
                        saving = false
                    }
                }
                .disabled(trimmed.isEmpty || trimmed.count > DishCombine.maxTitleLength || saving)
                .accessibilityIdentifier("combine.save")
            }
        }
        .task {
            let title = await model.suggestDishTitle(for: entries)
            // The user may have typed meanwhile: their name wins.
            if name.isEmpty { name = title }
            suggesting = false
        }
    }
}
