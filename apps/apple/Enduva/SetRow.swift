import EnduvaKit
import SwiftUI

/// One set while logging: kind, weight, reps, RPE, RIR and done. Typed values are saved when the field loses focus
/// or the set is checked off. The previous workout's values of this set are the fields' placeholders, and checking
/// off a set with empty fields takes them.
struct SetRow: View {
    let number: Int
    let set: LoggedSet
    let exercise: LoggedExercise
    /// The same set in the last finished workout with this exercise.
    let previous: WorkoutSetData?
    let model: WorkoutModel

    @State private var weight: Double?
    @State private var reps: Int?
    @FocusState private var focus: Field?

    private enum Field { case weight, reps }

    var body: some View {
        HStack(spacing: 8) {
            kindMenu
            TextField(
                "workout.set.kg", value: $weight, format: .number, prompt: prompt(previous?.weightKg, "workout.set.kg")
            )
            .keyboardType(.decimalPad).frame(minWidth: 56).focused($focus, equals: .weight)
            .accessibilityIdentifier("workout.set.weight")
            TextField(
                "workout.set.reps", value: $reps, format: .number, prompt: prompt(previous?.reps, "workout.set.reps")
            )
            .keyboardType(.numberPad).frame(minWidth: 44).focused($focus, equals: .reps)
            .accessibilityIdentifier("workout.set.reps")
            effortMenu
            Button {
                save(completed: !set.isCompleted)
            } label: {
                Image(systemName: set.isCompleted ? "checkmark.circle.fill" : "circle")
                    .font(.title2).frame(minWidth: 44, minHeight: 44)
                    .foregroundStyle(set.isCompleted ? Palette.primary : Palette.muted)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(set.isCompleted ? "workout.set.undo" : "workout.set.done"))
            .accessibilityIdentifier("workout.set.done")
        }
        .textFieldStyle(.roundedBorder)
        .onAppear(perform: reset)
        .onChange(of: set.data) { reset() }
        .onChange(of: weight) { draft() }
        .onChange(of: reps) { draft() }
        .onChange(of: focus) { _, field in
            if field == nil { Task { await model.saveDrafts() } }
        }
    }

    private var kindMenu: some View {
        Menu {
            Picker("workout.set.kind", selection: binding(\.kind)) {
                ForEach(WorkoutSetKind.allCases, id: \.self) { kind in Text(kind.label).tag(kind) }
            }
        } label: {
            Text(verbatim: set.data.kind == .normal ? "\(number)" : set.data.kind.badge)
                .font(.subheadline.weight(.semibold).monospacedDigit())
                .foregroundStyle(set.data.kind == .normal ? Palette.text : Palette.primary)
                .frame(minWidth: 28, minHeight: 44)
        }
        .accessibilityLabel(Text("workout.set.kind"))
    }

    private var effortMenu: some View {
        Menu {
            Picker("workout.set.rpe", selection: binding(\.rpe)) {
                Text("workout.set.none").tag(Double?.none)
                ForEach(Array(stride(from: 6.0, through: 10.0, by: 0.5)), id: \.self) { value in
                    Text(value, format: .number).tag(Double?.some(value))
                }
            }
            Picker("workout.set.rir", selection: binding(\.rir)) {
                Text("workout.set.none").tag(Int?.none)
                ForEach(0...5, id: \.self) { value in Text(value, format: .number).tag(Int?.some(value)) }
            }
        } label: {
            effortLabel.font(.caption.monospacedDigit()).foregroundStyle(Palette.muted).frame(
                minWidth: 52, minHeight: 44)
        }
        .accessibilityLabel(Text("workout.set.effort"))
    }

    @ViewBuilder private var effortLabel: some View {
        if let rpe = set.data.rpe {
            Text("workout.set.rpeValue \(rpe.formatted())")
        } else if let rir = set.data.rir {
            Text("workout.set.rirValue \(rir)")
        } else {
            Text("workout.set.effortEmpty")
        }
    }

    /// A field of the set, saved as soon as it is picked.
    private func binding<Value>(_ path: WritableKeyPath<WorkoutSetData, Value>) -> Binding<Value> {
        Binding(
            get: { set.data[keyPath: path] },
            set: { value in
                var data = values()
                data[keyPath: path] = value
                Task { await model.save(set, data, in: exercise) }
            })
    }

    /// The previous value as the placeholder, else the field's name.
    private func prompt(_ value: Int?, _ name: LocalizedStringKey) -> Text {
        prompt(value.map(Double.init), name)
    }

    private func prompt(_ value: Double?, _ name: LocalizedStringKey) -> Text {
        guard let value else { return Text(name) }
        return Text(verbatim: value.formatted())
    }

    /// Hands the typed values to the model, which saves them before any action that reads the sets.
    private func draft() {
        let data = values()
        guard data.weightKg != set.data.weightKg || data.reps != set.data.reps else { return }
        model.draft(set, weightKg: data.weightKg, reps: data.reps)
    }

    private func reset() {
        weight = set.data.weightKg
        reps = set.data.reps
    }

    /// The set with the typed weight and reps.
    private func values() -> WorkoutSetData {
        var data = set.data
        data.weightKg = weight.map { min(max($0, 0), 1000) }
        data.reps = reps.map { min(max($0, 0), 10_000) }
        return data
    }

    private func save(completed: Bool) {
        var data = values()
        if completed, !set.isCompleted {
            data.weightKg = data.weightKg ?? previous?.weightKg
            data.reps = data.reps ?? previous?.reps
        }
        data.completedAt = completed ? (set.data.completedAt ?? .now) : nil
        Task { await model.save(set, data, in: exercise) }
    }
}

extension WorkoutSetKind {
    var label: LocalizedStringKey {
        switch self {
        case .normal: "workout.kind.normal"
        case .warmup: "workout.kind.warmup"
        case .drop: "workout.kind.drop"
        case .failure: "workout.kind.failure"
        }
    }

    /// The short mark in place of the set number.
    var badge: String {
        switch self {
        case .normal: ""
        case .warmup: String(localized: "workout.kind.warmup.badge")
        case .drop: String(localized: "workout.kind.drop.badge")
        case .failure: String(localized: "workout.kind.failure.badge")
        }
    }
}
