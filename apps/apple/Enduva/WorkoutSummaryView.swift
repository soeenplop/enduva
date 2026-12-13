import EnduvaKit
import SwiftUI

/// After finishing: duration, volume, sets and exercises of the workout.
struct WorkoutSummaryView: View {
    let workout: LoggedWorkout
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            CardPage {
                PageTitle(text: "summary.title")
                Text(verbatim: workout.workout.title).font(.headline).foregroundStyle(Palette.text)
                WorkoutStatsCard(summary: WorkoutSummary(workout))
                Button("summary.done") { dismiss() }
                    .buttonStyle(.fjordPrimary).accessibilityIdentifier("summary.done")
            }
        }
    }
}

/// A workout's duration, volume, sets and exercises.
struct WorkoutStatsCard: View {
    let summary: WorkoutSummary

    var body: some View {
        FjordCard(spacing: 12) {
            row("summary.duration") {
                Text(
                    Duration.seconds(summary.duration),
                    format: .units(allowed: [.hours, .minutes], width: .abbreviated))
            }
            row("summary.volume") { Text(verbatim: WorkoutFormat.volume(summary.volumeKg)) }
                .accessibilityIdentifier("summary.volume")
            row("summary.sets") { Text(summary.completedSets, format: .number) }
            row("summary.exercises") { Text(summary.exercises, format: .number) }
        }
    }

    private func row(_ title: LocalizedStringKey, @ViewBuilder value: () -> Text) -> some View {
        LabeledContent {
            value().font(.headline.monospacedDigit()).foregroundStyle(Palette.text)
        } label: {
            Text(title).foregroundStyle(Palette.muted)
        }
        .accessibilityElement(children: .combine)
    }
}
