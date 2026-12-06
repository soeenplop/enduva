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

/// Binds workout models' Live Activity changes to the session that created them. Invalidating (sign-out, account
/// switch) ends the activity and drops every later change of the models bound before, so a refresh still running for
/// the old session can't restore its workout or dismiss the next session's one.
@MainActor final class LiveActivityGate {
    private var generation = 0
    private let show: @MainActor (WorkoutActivityContent?) -> Void

    init(show: @escaping @MainActor (WorkoutActivityContent?) -> Void = WorkoutLiveActivity.show) {
        self.show = show
    }

    /// The callback for a model of the current session; it does nothing once the session is invalidated.
    func bind() -> @MainActor (WorkoutActivityContent?) -> Void {
        let bound = generation
        return { [weak self] content in
            guard let self, generation == bound else { return }
            show(content)
        }
    }

    func invalidate() {
        generation += 1
        show(nil)
    }
}
