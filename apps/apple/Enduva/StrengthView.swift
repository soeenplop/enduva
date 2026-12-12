import EnduvaKit
import SwiftUI

/// The strength entry: resume the workout in progress, start one empty or from a routine, and the finished workouts.
/// Lives in a `NavigationStack`.
struct StrengthView: View {
    let model: WorkoutModel
    /// The AI analysis requests for a workout's detail; without them the detail has no analysis card.
    var analysis: ActivityAnalysisCard.Requests?
    @State private var logging = false
    /// The workout whose "Save to Health from iPhone" waits for the user to confirm the warning.
    @State private var savingFromPhone: LoggedWorkout?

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
            if !model.loggedExercises.isEmpty { progress }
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

    /// The logged exercises, each opening its records and charts.
    private var progress: some View {
        FjordCard(spacing: 8) {
            CardTitle(text: "strength.progress")
            ForEach(model.loggedExercises, id: \.self) { id in
                let name = model.names[id] ?? String(localized: "workout.exercise.unknown")
                NavigationLink {
                    ExerciseProgressView(name: name, progress: model.progress(of: id))
                } label: {
                    Label {
                        Text(verbatim: name)
                    } icon: {
                        Image(systemName: "chart.line.uptrend.xyaxis")
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                }
                .accessibilityIdentifier("strength.progress.exercise")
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
                NavigationLink {
                    WorkoutDetailView(
                        workout: workout, names: model.names, analysis: analysis?.model(id: workout.id),
                        consents: analysis?.consents)
                } label: {
                    historyLine(workout, summary: summary)
                }
                .accessibilityIdentifier("strength.history.open")
                if model.isHealthSavePending(workout) { healthPending(workout) }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("strength.history.row")
        }
        .confirmationDialog(
            "strength.health.warning.title",
            isPresented: Binding(get: { savingFromPhone != nil }, set: { if !$0 { savingFromPhone = nil } }),
            titleVisibility: .visible, presenting: savingFromPhone
        ) { workout in
            Button("strength.health.warning.confirm") { Task { await model.saveToHealthFromPhone(workout) } }
        } message: { _ in
            Text("strength.health.warning.message")
        }
    }

    /// A history row's title, start and totals, opening the workout's detail.
    private func historyLine(_ workout: LoggedWorkout, summary: WorkoutSummary) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: workout.workout.title).font(.headline).foregroundStyle(Palette.text)
                Text(workout.workout.startedAt, format: .dateTime.weekday().day().month().hour().minute())
                    .font(.subheadline).foregroundStyle(Palette.muted)
                Text("strength.history.line \(summary.completedSets) \(WorkoutFormat.volume(summary.volumeKg))")
                    .font(.subheadline).foregroundStyle(Palette.muted)
            }
            Spacer()
            Image(systemName: "chevron.right").foregroundStyle(Palette.muted).accessibilityHidden(true)
        }
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(.rect)
    }

    /// The Watch saves this workout, but its outcome hasn't arrived: never a takeover on a timeout, only the user's
    /// explicit choice after a warning (02-architecture → Strength session recording).
    private func healthPending(_ workout: LoggedWorkout) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Label("strength.health.pending", systemImage: "clock.arrow.circlepath")
                .font(.subheadline).foregroundStyle(Palette.muted)
            Button("strength.health.saveFromPhone") { savingFromPhone = workout }
                .font(.subheadline).frame(minHeight: 44).accessibilityIdentifier("strength.health.saveFromPhone")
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
    /// A weight in kg with up to one decimal, e.g. "112.5 kg".
    static func weight(_ kg: Double) -> String {
        Measurement(value: kg, unit: UnitMass.kilograms)
            .formatted(
                .measurement(
                    width: .abbreviated, usage: .asProvided,
                    numberFormatStyle: .number.precision(.fractionLength(0...1))))
    }

    /// A volume in kg, e.g. "1,250 kg".
    static func volume(_ kg: Double) -> String {
        Measurement(value: kg, unit: UnitMass.kilograms)
            .formatted(
                .measurement(
                    width: .abbreviated, usage: .asProvided, numberFormatStyle: .number.precision(.fractionLength(0))))
    }
}
