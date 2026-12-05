import EnduvaKit
import SwiftUI

/// Logging the workout in progress: its exercises with their sets, adding exercises from the catalog, finishing or
/// discarding it. Every change is saved on the device at once and synced when online.
struct WorkoutLogView: View {
    let model: WorkoutModel
    @State private var picking = false
    @State private var confirmDiscard = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Group {
            if let workout = model.active {
                list(workout)
            } else {
                ContentUnavailableView("workout.none", systemImage: "dumbbell")
            }
        }
        .safeAreaInset(edge: .bottom) {
            // A rest that ended while the screen was closed isn't shown again.
            if let ends = model.restEnds, ends > .now { RestTimerBar(ends: ends, model: model) }
        }
        .navigationTitle(Text(verbatim: model.active?.workout.title ?? ""))
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $picking) {
            ExercisePickerView(catalog: model.catalog) { await model.add($0) }
        }
        .confirmationDialog("workout.discard.confirm", isPresented: $confirmDiscard, titleVisibility: .visible) {
            Button("workout.discard", role: .destructive) {
                Task {
                    await model.discard()
                    dismiss()
                }
            }
        }
    }

    private func list(_ workout: LoggedWorkout) -> some View {
        List {
            Section {
                TimelineView(.periodic(from: workout.workout.startedAt, by: 1)) { context in
                    LabeledContent("workout.elapsed") {
                        Text(
                            Duration.seconds(context.date.timeIntervalSince(workout.workout.startedAt)),
                            format: .time(pattern: .hourMinuteSecond)
                        )
                        .monospacedDigit()
                    }
                }
            }
            ForEach(workout.exercises) { exercise in
                Section {
                    ForEach(Array(exercise.sets.enumerated()), id: \.element.id) { index, set in
                        SetRow(
                            number: index + 1, set: set, exercise: exercise,
                            previous: model.previousSets(of: exercise)[safe: index], model: model)
                    }
                    .onDelete { offsets in
                        Task { for index in offsets { await model.remove(exercise.sets[index]) } }
                    }
                    Button("workout.addSet") { Task { await model.addSet(to: exercise) } }
                        .accessibilityIdentifier("workout.addSet")
                } header: {
                    exerciseHeader(exercise)
                }
            }
            Section {
                Button("workout.addExercise", systemImage: "plus") { picking = true }
                    .accessibilityIdentifier("workout.addExercise")
                Button("workout.finish") {
                    Task {
                        _ = await model.finish()
                        dismiss()
                    }
                }
                .bold()
                .accessibilityIdentifier("workout.finish")
                Button("workout.discard", role: .destructive) { confirmDiscard = true }
            }
            if model.failed { Text("workout.failed").foregroundStyle(Palette.danger) }
        }
    }

    private func exerciseHeader(_ exercise: LoggedExercise) -> some View {
        HStack {
            if let name = model.name(of: exercise) {
                Text(verbatim: name)
            } else {
                Text("workout.exercise.unknown")
            }
            Spacer()
            Menu {
                Button("workout.exercise.remove", role: .destructive) { Task { await model.remove(exercise) } }
            } label: {
                Image(systemName: "ellipsis").frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityLabel(Text("workout.exercise.options"))
        }
    }
}
