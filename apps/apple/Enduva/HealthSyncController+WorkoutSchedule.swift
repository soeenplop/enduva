import EnduvaKit
import Foundation

/// The Apple Watch workout schedule (task 4.4): synced on launch, on return to the foreground, after the app changes
/// the plan and when HealthKit wakes the app for a new workout; bound to the signed-in account, cleared on sign-out.
extension HealthSyncController {
    /// The plan's sessions in the Workout app on the Apple Watch, one schedule per app.
    private static let appWorkoutSchedule = WorkoutScheduleModel(scheduler: WorkoutKitScheduler())

    var workoutSchedule: WorkoutScheduleModel { Self.appWorkoutSchedule }

    /// The plan's sessions, read on the session current now; an answer after the session ended is dropped.
    func plannedSessions(auth: AuthModel) -> PlannedSessionsFetch {
        let session = auth.sessionId
        let source = APIPlanSource(client: auth.sessionClient(forSession: session))
        return { from, to in
            let sessions = try await source.sessions(from: from, to: to)
            guard auth.isSessionActive(session) else { throw CancellationError() }
            return sessions
        }
    }

    /// Binds the signed-in account (removing another account's workouts) and syncs.
    func bindWorkoutSchedule(auth: AuthModel) async {
        await workoutSchedule.bind(account: auth.accountId)
        await syncWorkoutSchedule(auth: auth)
    }

    func syncWorkoutSchedule(auth: AuthModel) async {
        guard workoutSchedule.account != nil, workoutSchedule.account == auth.accountId else { return }
        await workoutSchedule.sync(sessions: plannedSessions(auth: auth))
    }

    /// After a HealthKit background launch the views haven't bound the account yet: binds it first, then syncs, so a
    /// plan changed on the web (or a session done) reaches the Watch without opening the app.
    func syncWorkoutScheduleInBackground(auth: AuthModel) async {
        if workoutSchedule.account != auth.accountId { await workoutSchedule.bind(account: auth.accountId) }
        await syncWorkoutSchedule(auth: auth)
    }
}
