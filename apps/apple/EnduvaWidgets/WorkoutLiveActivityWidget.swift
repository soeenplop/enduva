import ActivityKit
import EnduvaKit
import SwiftUI
import WidgetKit

/// The running strength workout on the Lock Screen and in the Dynamic Island: the current exercise and set, the rest
/// countdown while one runs, else the elapsed time. The app starts, updates and ends it (`WorkoutLiveActivity`).
struct WorkoutLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WorkoutActivityAttributes.self) { context in
            LockScreenView(attributes: context.attributes, state: context.state)
                .activityBackgroundTint(Palette.surface)
                .activitySystemActionForegroundColor(Palette.text)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label {
                        ExerciseName(state: context.state)
                    } icon: {
                        Image(systemName: "dumbbell.fill").foregroundStyle(Palette.primary)
                    }
                    .font(.headline).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Clock(attributes: context.attributes, state: context.state).font(.title3)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    SetLine(state: context.state).font(.subheadline).foregroundStyle(.secondary)
                }
            } compactLeading: {
                Image(systemName: "dumbbell.fill").foregroundStyle(Palette.primary)
            } compactTrailing: {
                Clock(attributes: context.attributes, state: context.state, label: false).frame(maxWidth: 56)
            } minimal: {
                Image(systemName: context.state.restEnds == nil ? "dumbbell.fill" : "timer")
                    .foregroundStyle(Palette.primary)
            }
        }
    }
}

private struct LockScreenView: View {
    let attributes: WorkoutActivityAttributes
    let state: WorkoutActivityAttributes.ContentState

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: attributes.title).font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
                ExerciseName(state: state).font(.headline).foregroundStyle(Palette.text)
                SetLine(state: state).font(.subheadline).foregroundStyle(Palette.muted)
            }
            .lineLimit(1)
            Spacer()
            Clock(attributes: attributes, state: state).font(.title2).foregroundStyle(Palette.text)
        }
        .padding(16)
    }
}

private struct ExerciseName: View {
    let state: WorkoutActivityAttributes.ContentState

    var body: some View {
        if let exercise = state.exercise {
            Text(verbatim: exercise)
        } else if state.setCount == 0 {
            Text("liveActivity.noExercise")
        } else {
            Text("liveActivity.exercise.unknown")
        }
    }
}

private struct SetLine: View {
    let state: WorkoutActivityAttributes.ContentState

    var body: some View {
        if let set = state.set {
            Text("liveActivity.set \(set) \(state.setCount)")
        } else {
            Text("liveActivity.completedSets \(state.completedSets)")
        }
    }
}

/// The rest countdown while a rest runs, else the time since the start; both tick on their own.
private struct Clock: View {
    let attributes: WorkoutActivityAttributes
    let state: WorkoutActivityAttributes.ContentState
    var label = true

    var body: some View {
        VStack(alignment: .trailing, spacing: 0) {
            if let ends = state.restEnds {
                if label {
                    Text("liveActivity.rest").font(.caption2.weight(.semibold)).foregroundStyle(Palette.primary)
                }
                Text(timerInterval: min(Date.now, ends)...ends, countsDown: true)
            } else {
                if label { Text("liveActivity.elapsed").font(.caption2.weight(.semibold)).foregroundStyle(.secondary) }
                Text(attributes.startedAt, style: .timer)
            }
        }
        .monospacedDigit().fontWeight(.semibold).multilineTextAlignment(.trailing)
    }
}
