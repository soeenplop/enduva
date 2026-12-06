import Foundation

/// The Apple Health side of a Watch-only workout: the Watch's `HKWorkoutSession` with its live builder (task 2.8b).
@MainActor
public protocol WorkoutSessionRecorder: AnyObject {
    /// Whether a session runs, so a workout resumed after a relaunch without one isn't ended through it.
    var isRecording: Bool { get }
    /// Starts the session for the Enduva workout `workoutId`; throws when Health is unavailable or refused, or once the
    /// Enduva session of `ticket` (the one the start was requested in) has ended: checked when the HealthKit session is
    /// created, so a start that waited past a wipe never records into the next session.
    func start(workoutId: UUID, at date: Date, ticket: SessionTicket) async throws
    /// Ends the session at `date` and saves the `HKWorkout` once, tagged with the Enduva workout id: `saved` with its
    /// UUID and the heart rate, or `lost` when the save failed.
    func end(at date: Date) async -> RecordedHealth
    /// Ends the session without saving anything to Health (the workout was discarded).
    func discard()
}

extension WorkoutLogger {
    /// Starts a Watch-only workout and its workout session. The Enduva workout is written first and stays intact
    /// whatever happens to the session; a session that doesn't start is reported `lost`, the explicit signal that lets
    /// the iPhone save to Health instead (task 2.9). `ticket` is the session the start was requested in.
    @MainActor @discardableResult
    public func startOnWatch(
        title: String, routine: SyncItem<RoutineData>?, recorder: any WorkoutSessionRecorder,
        ticket: SessionTicket = .unbound
    ) async throws -> UUID {
        let id = try await start(title: title, routine: routine, recording: .watchOnly)
        let startedAt = try await workout(id)?.workout.startedAt ?? now()
        do {
            try await recorder.start(workoutId: id, at: startedAt, ticket: ticket)
        } catch {
            try await recordHealth(id, RecordedHealth(status: .lost))
        }
        return id
    }

    /// Ends a Watch-only workout: the end time is stored first (it is what the Health workout ends with), then the
    /// session's outcome. Without a running session (e.g. after a relaunch) the recording is `lost`.
    @MainActor
    public func finishOnWatch(_ id: UUID, recorder: any WorkoutSessionRecorder) async throws {
        try await finish(id)
        let endedAt = try await workout(id)?.workout.endedAt ?? now()
        let health = recorder.isRecording ? await recorder.end(at: endedAt) : RecordedHealth(status: .lost)
        try await recordHealth(id, health)
    }
}
