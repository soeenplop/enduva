import EnduvaKit
import SwiftUI

/// A finished workout from the history: its stats, its exercises with the sets done, and the AI analysis (#520).
struct WorkoutDetailView: View {
    let workout: LoggedWorkout
    /// The exercises' names by catalog id.
    let names: [UUID: String]
    /// The AI analysis card's model, when the detail shows one.
    @State private var analysis: ActivityAnalysisModel?
    let consents: ConsentsModel?

    init(
        workout: LoggedWorkout, names: [UUID: String], analysis: ActivityAnalysisModel? = nil,
        consents: ConsentsModel? = nil
    ) {
        self.workout = workout
        self.names = names
        _analysis = State(initialValue: analysis)
        self.consents = consents
    }

    var body: some View {
        CardPage {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: workout.workout.title).font(.manrope(24, relativeTo: .title))
                    .foregroundStyle(Palette.text)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("workout.detail.title")
                Text(workout.workout.startedAt, format: .dateTime.weekday().day().month().hour().minute())
                    .font(.subheadline).foregroundStyle(Palette.muted)
            }
            WorkoutStatsCard(summary: WorkoutSummary(workout))
            if let analysis {
                ActivityAnalysisCard(model: analysis, consents: consents, noneHint: "analysis.none.workout")
            }
            if !workout.exercises.isEmpty { exercises }
        }
        .navigationBarTitleDisplayMode(.inline)
    }

    private var exercises: some View {
        FjordCard(spacing: 8) {
            CardTitle(text: "summary.exercises")
            ForEach(workout.exercises) { exercise in
                LabeledContent {
                    Text("workout.detail.sets \(exercise.sets.filter(\.isCompleted).count)")
                        .foregroundStyle(Palette.muted)
                } label: {
                    Text(verbatim: name(of: exercise)).foregroundStyle(Palette.text)
                }
                .frame(minHeight: 44)
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func name(of exercise: LoggedExercise) -> String {
        exercise.exerciseId.flatMap { names[$0] } ?? String(localized: "workout.exercise.unknown")
    }
}
