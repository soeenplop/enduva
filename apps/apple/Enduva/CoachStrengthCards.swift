import EnduvaKit
import SwiftUI

// The overviews of the coach's strength cards (#86 phase 2) and the screens they open.

/// A workout's duration, volume and session RPE, and its exercises with their sets.
struct CoachWorkoutOverview: View {
    let workout: CoachWorkoutCard

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: CoachSetFormat.facts(workout)).font(.subheadline).foregroundStyle(Palette.muted)
                .monospacedDigit()
            CoachExercises(exercises: workout.exercises)
        }
    }
}

/// The exercises, each with a line per group of equal sets, and in a routine the rest.
struct CoachExercises: View {
    let exercises: [CoachCardExercise]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(exercises.enumerated()), id: \.offset) { _, exercise in
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        if let name = exercise.name {
                            Text(verbatim: name)
                        } else {
                            Text("workout.exercise.unknown")
                        }
                        if let rest = exercise.restS, rest > 0 {
                            Text("coach.card.rest \(CoachSetFormat.seconds(rest))")
                                .font(.footnote).foregroundStyle(Palette.muted)
                        }
                    }
                    Spacer()
                    VStack(alignment: .trailing, spacing: 2) {
                        ForEach(Array(exercise.sets.enumerated()), id: \.offset) { _, sets in
                            Text(verbatim: CoachSetFormat.sets(sets))
                        }
                    }
                    .foregroundStyle(Palette.muted).monospacedDigit().multilineTextAlignment(.trailing)
                }
                .font(.subheadline)
                .accessibilityElement(children: .combine)
            }
        }
    }
}

enum CoachSetFormat {
    /// Equal sets in a line, e.g. "3 × 8–10 · 80 kg" or "1 × 5 · 40 kg · Warm-up".
    static func sets(_ sets: CoachSets, locale: Locale = .current) -> String {
        var measures: [String] = []
        if let reps = sets.reps {
            if let max = sets.repsMax, max > reps {
                measures.append("\(reps)–\(max)")
            } else {
                measures.append("\(reps)")
            }
        }
        if let distance = sets.distanceM {
            measures.append("\(distance.formatted(.number.precision(.fractionLength(0)).locale(locale))) m")
        }
        if let duration = sets.durationS { measures.append(seconds(duration)) }
        var parts: [String]
        if measures.isEmpty {
            parts = [String(localized: "workout.detail.sets \(sets.count)", locale: locale)]
        } else {
            parts = ["\(sets.count) × \(measures[0])"] + measures.dropFirst()
        }
        if let weight = sets.weightKg, weight > 0 {
            parts.append("\(weight.formatted(.number.precision(.fractionLength(0...2)).locale(locale))) kg")
        }
        if let kind = kind(sets.kind) { parts.append(kind) }
        return parts.joined(separator: " · ")
    }

    /// E.g. "45 min · 1,920 kg · RPE 7".
    static func facts(_ workout: CoachWorkoutCard) -> String {
        var parts = ["\(workout.durationMin.formatted(.number.precision(.fractionLength(0)))) min"]
        if workout.volumeKg > 0 { parts.append(WorkoutFormat.volume(workout.volumeKg)) }
        if let rpe = workout.rpe { parts.append("RPE \(rpe.formatted())") }
        return parts.joined(separator: " · ")
    }

    /// A short time, e.g. a rest or a timed set: "45 s", from 100 s on "2:30 min".
    static func seconds(_ seconds: Double) -> String {
        let seconds = Int(seconds.rounded())
        if seconds < 100 { return "\(seconds) s" }
        return
            "\(Duration.seconds(seconds).formatted(.time(pattern: seconds < 3600 ? .minuteSecond : .hourMinuteSecond))) min"
    }

    private static func kind(_ kind: String) -> String? {
        switch kind {
        case "warmup": String(localized: "workout.kind.warmup")
        case "drop": String(localized: "workout.kind.drop")
        case "failure": String(localized: "workout.kind.failure")
        default: nil
        }
    }
}

/// The workout a card links to, once this device has it: the coach wrote it on the server, so it may need a sync.
struct CoachWorkoutLink: View {
    let model: WorkoutModel
    let workoutId: UUID
    let analysis: ActivityAnalysisCard.Requests?
    @State private var synced = false

    var body: some View {
        if let workout = model.history.first(where: { $0.id == workoutId }) {
            WorkoutDetailView(
                workout: workout, names: model.names, analysis: analysis?.model(id: workoutId),
                consents: analysis?.consents)
        } else {
            CardPage {
                if synced {
                    AnalysisHint(text: "coach.card.workout.missing")
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            .task {
                await model.load()
                if !model.history.contains(where: { $0.id == workoutId }) { await model.refresh() }
                synced = true
            }
        }
    }
}
