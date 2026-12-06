import EnduvaKit
import SwiftUI
import WatchKit

/// The routines to start a Watch-only workout from (task 2.8b). They come from the iPhone or the web with the sync.
struct RoutinePickerView: View {
    let model: WatchWorkoutModel

    var body: some View {
        List {
            if model.routines.isEmpty {
                Text("watch.routines.empty").font(.footnote).foregroundStyle(Palette.muted)
            }
            ForEach(model.routines) { routine in
                Button(routine.payload.name) { Task { await model.start(routine) } }
            }
        }
        .navigationTitle(Text("watch.routines.title"))
        .task { await model.refresh() }
    }
}

/// The workout in progress: the current set with Digital Crown input, the heart rate, and on the next page finishing
/// or discarding it. The rest after a set covers it until it ends, with a haptic.
struct WatchWorkoutView: View {
    let model: WatchWorkoutModel
    let heartRate: Double?

    var body: some View {
        TabView {
            if let active = model.active, let current = active.current {
                SetPage(model: model, exercise: current.exercise, openSet: current.openSet, heartRate: heartRate)
            }
            VStack(spacing: 8) {
                Button("watch.workout.finish") { Task { await model.finish() } }.tint(Palette.primary)
                Button("watch.workout.discard", role: .destructive) { Task { await model.discard() } }
                if model.failed { Text("watch.workout.failed").font(.footnote).foregroundStyle(Palette.muted) }
            }
        }
        .tabViewStyle(.verticalPage)
        .overlay {
            if let ends = model.restEnds { RestView(model: model, ends: ends) }
        }
        .preferredColorScheme(.dark)
    }
}

/// The exercise's first open set, its weight and reps set with the Digital Crown, or "all done" with another set.
private struct SetPage: View {
    let model: WatchWorkoutModel
    let exercise: LoggedExercise
    let openSet: Int?
    let heartRate: Double?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(model.name(of: exercise) ?? String(localized: "watch.exercise.unknown"))
                .font(.manrope(16, relativeTo: .headline)).foregroundStyle(Palette.text).lineLimit(2)
            if let heartRate {
                Label("watch.heartRate \(Int(heartRate.rounded()))", systemImage: "heart.fill")
                    .font(.footnote).foregroundStyle(Palette.muted)
            }
            if let openSet, let set = exercise.sets[safe: openSet] {
                Text("watch.set \(openSet + 1) \(exercise.sets.count)").font(.caption).foregroundStyle(Palette.primary)
                SetEditor(model: model, exercise: exercise, set: set).id(set.id)
            } else {
                Text("watch.set.allDone").font(.footnote).foregroundStyle(Palette.muted)
                Button("watch.set.add") { Task { await model.addSet(to: exercise) } }
            }
        }
    }
}

/// Weight and reps of one set: tap a value to focus it, turn the Crown to change it, then check the set off.
private struct SetEditor: View {
    enum Field { case weight, reps }

    let model: WatchWorkoutModel
    let exercise: LoggedExercise
    let set: LoggedSet
    @State private var weight: Double
    @State private var reps: Double
    @FocusState private var focus: Field?

    init(model: WatchWorkoutModel, exercise: LoggedExercise, set: LoggedSet) {
        self.model = model
        self.exercise = exercise
        self.set = set
        _weight = State(initialValue: set.data.weightKg ?? 0)
        _reps = State(initialValue: Double(set.data.reps ?? 0))
    }

    var body: some View {
        VStack(spacing: 6) {
            HStack {
                value("watch.set.weight", weight.formatted(.number.precision(.fractionLength(0...1))), .weight)
                    .digitalCrownRotation($weight, from: 0, through: 500, by: 2.5, sensitivity: .medium)
                value("watch.set.reps", reps.formatted(.number.precision(.fractionLength(0))), .reps)
                    .digitalCrownRotation($reps, from: 0, through: 100, by: 1, sensitivity: .low)
            }
            Button("watch.set.done") {
                Task {
                    await model.complete(set, weightKg: weight > 0 ? weight : nil, reps: Int(reps), in: exercise)
                }
            }
            .tint(Palette.primary)
        }
        .onAppear { focus = .weight }
    }

    private func value(_ title: LocalizedStringKey, _ text: String, _ field: Field) -> some View {
        VStack(spacing: 0) {
            Text(title).font(.caption2).foregroundStyle(Palette.muted)
            Text(verbatim: text).font(.title3.monospacedDigit().weight(.semibold))
                .foregroundStyle(focus == field ? Palette.primary : Palette.text)
        }
        .frame(maxWidth: .infinity)
        .padding(4)
        .background(Palette.surface, in: .rect(cornerRadius: 8))
        .focusable()
        .focused($focus, equals: field)
        .onTapGesture { focus = field }
        .accessibilityElement(children: .combine)
    }
}

/// The rest countdown with ±15 seconds and skip. It ends with a haptic, also with the wrist down: the workout session
/// keeps the app running, and the haptic waits on the end time, not on the screen.
private struct RestView: View {
    let model: WatchWorkoutModel
    let ends: Date

    var body: some View {
        VStack(spacing: 6) {
            Text("watch.rest.title").font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
            Text(timerInterval: Date.now...max(.now, ends), countsDown: true)
                .font(.title.monospacedDigit().weight(.semibold)).foregroundStyle(Palette.text)
                .multilineTextAlignment(.center)
            HStack {
                Button {
                    model.extendRest(by: -15)
                } label: {
                    Image(systemName: "minus")
                }
                .accessibilityLabel(Text("watch.rest.shorter"))
                Button {
                    model.extendRest(by: 15)
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel(Text("watch.rest.longer"))
            }
            Button("watch.rest.skip") { model.skipRest() }.tint(Palette.primary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.background)
        .task(id: ends) {
            try? await Task.sleep(for: .seconds(max(0, ends.timeIntervalSinceNow)))
            guard !Task.isCancelled else { return }
            WKInterfaceDevice.current().play(.stop)
            model.skipRest()
        }
    }
}

/// What the finished workout came to.
struct WorkoutSummarySheet: View {
    let workout: LoggedWorkout

    var body: some View {
        let summary = WorkoutSummary(workout)
        VStack(alignment: .leading, spacing: 4) {
            Text("watch.summary.title").font(.manrope(16, relativeTo: .headline)).foregroundStyle(Palette.text)
            Text(Duration.seconds(summary.duration), format: .time(pattern: .hourMinuteSecond))
                .font(.title3.monospacedDigit())
            Text("watch.summary.sets \(summary.completedSets)").foregroundStyle(Palette.muted)
            if let heart = workout.workout.avgHeartRate {
                Label("watch.heartRate \(Int(heart.rounded()))", systemImage: "heart.fill").foregroundStyle(
                    Palette.muted)
            }
        }
    }
}

extension Array {
    /// The element at `index`, or nil past the end.
    fileprivate subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}
