import EnduvaKit
import SwiftUI

/// The strength entry: resume the workout in progress, start one empty or from a routine, and the finished workouts.
/// Lives in a `NavigationStack`.
struct StrengthView: View {
    let model: WorkoutModel
    @State private var logging = false

    var body: some View {
        CardPage {
            PageTitle(text: "strength.title")
            if let active = model.active {
                FjordCard(spacing: 8) {
                    Eyebrow(text: "strength.active", color: Palette.primary)
                    Text(verbatim: active.workout.title).font(.headline).foregroundStyle(Palette.text)
                    Button("strength.resume") { logging = true }
                        .buttonStyle(.fjordPrimary).accessibilityIdentifier("strength.resume")
                }
            } else {
                Button("strength.startEmpty") { start(nil) }
                    .buttonStyle(.fjordPrimary).accessibilityIdentifier("strength.startEmpty")
                if !model.routines.isEmpty { routines }
            }
            if model.failed { NoteBox(text: "workout.failed") }
            history
        }
        .navigationTitle(Text("strength.title"))
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(isPresented: $logging) { WorkoutLogView(model: model) }
        .sheet(item: Binding(get: { model.finished }, set: { model.finished = $0 })) { workout in
            WorkoutSummaryView(workout: workout)
        }
        .refreshable { await model.refresh() }
        .task {
            await model.load()
            await model.refresh()
        }
    }

    private var routines: some View {
        FjordCard(spacing: 8) {
            CardTitle(text: "strength.routines")
            ForEach(model.routines) { routine in
                Button {
                    start(routine)
                } label: {
                    Label {
                        Text(verbatim: routine.payload.name)
                    } icon: {
                        Image(systemName: "play.circle")
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                }
                .accessibilityIdentifier("strength.routine")
            }
        }
    }

    @ViewBuilder private var history: some View {
        CardTitle(text: "strength.history")
        if model.history.isEmpty {
            Text("strength.history.empty").font(.subheadline).foregroundStyle(Palette.muted)
        }
        ForEach(model.history) { workout in
            let summary = WorkoutSummary(workout)
            FjordCard(spacing: 4) {
                Text(verbatim: workout.workout.title).font(.headline).foregroundStyle(Palette.text)
                Text(workout.workout.startedAt, format: .dateTime.weekday().day().month().hour().minute())
                    .font(.subheadline).foregroundStyle(Palette.muted)
                Text("strength.history.line \(summary.completedSets) \(WorkoutFormat.volume(summary.volumeKg))")
                    .font(.subheadline).foregroundStyle(Palette.muted)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("strength.history.row")
        }
    }

    private func start(_ routine: SyncItem<RoutineData>?) {
        Task {
            await model.start(routine, title: String(localized: "strength.defaultTitle"))
            logging = model.active != nil
        }
    }
}

enum WorkoutFormat {
    /// A volume in kg, e.g. "1,250 kg".
    static func volume(_ kg: Double) -> String {
        Measurement(value: kg, unit: UnitMass.kilograms)
            .formatted(
                .measurement(
                    width: .abbreviated, usage: .asProvided, numberFormatStyle: .number.precision(.fractionLength(0))))
    }
}
