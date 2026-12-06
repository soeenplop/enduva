import ActivityKit
import EnduvaKit
import Foundation

/// Starts, updates and ends the running workout's Live Activity (task 2.7), drawn by the EnduvaWidgets extension.
/// There is at most one: an activity of another workout, or any activity once no workout runs, is ended.
enum WorkoutLiveActivity {
    /// The latest change; each one runs after the one before, so two never both start an activity.
    private static var queue: Task<Void, Never>?

    static func show(_ content: WorkoutActivityContent?) {
        let previous = queue
        queue = Task {
            await previous?.value
            await apply(content)
        }
    }

    static func endAll() { show(nil) }

    /// Off the main actor: ActivityKit's `Activity` isn't sendable, so it stays in this one context.
    @concurrent nonisolated private static func apply(_ content: WorkoutActivityContent?) async {
        for activity in Activity<WorkoutActivityAttributes>.activities
        where activity.attributes != content?.attributes {
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        guard let content else { return }
        let next = ActivityContent(state: content.state, staleDate: nil)
        if let running = Activity<WorkoutActivityAttributes>.activities.first(where: {
            $0.activityState == .active
        }) {
            guard running.content.state != content.state else { return }
            await running.update(next)
        } else if ActivityAuthorizationInfo().areActivitiesEnabled {
            // Fails e.g. when the system limits activities; the workout goes on without one.
            _ = try? Activity.request(attributes: content.attributes, content: next)
        }
    }
}
