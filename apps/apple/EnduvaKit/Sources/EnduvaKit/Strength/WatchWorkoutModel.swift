import Foundation
import Observation

/// The Watch's strength logging (task 2.8b), without its views: the routines to start from, the workout in progress
/// with its workout session (Watch-only, or mirrored to the iPhone, task 2.9), the rest after each set, and the
/// finished workout for the summary. Every change is written to the Watch's own store first; a finished workout is
/// synced right away, everything else with the next sync (app activation), so logging works with the phone off and
/// without a network. While mirrored, every change also goes to the iPhone at once.
@MainActor @Observable
public final class WatchWorkoutModel {
    public private(set) var active: LoggedWorkout?
    public private(set) var routines: [SyncItem<RoutineData>] = []
    public private(set) var names: [UUID: String] = [:]
    /// When the running rest ends; nil without one.
    public private(set) var restEnds: Date?
    /// A change the store refused; shown until the next one succeeds.
    public private(set) var failed = false
    /// The workout just finished, for the summary.
    public var finished: LoggedWorkout?
    /// A start, finish or discard is running: until it is done, another one is ignored (e.g. a second tap).
    public private(set) var isBusy = false

    @ObservationIgnored private let store: WatchStrengthStore
    @ObservationIgnored public let recorder: any WorkoutSessionRecorder
    @ObservationIgnored private let now: () -> Date
    /// Whether the iPhone can be reached now, so a start mirrors to it.
    @ObservationIgnored private let phoneReachable: () -> Bool

    public init(
        store: WatchStrengthStore, recorder: any WorkoutSessionRecorder, now: @escaping () -> Date = Date.init,
        phoneReachable: @escaping () -> Bool = { false }
    ) {
        self.store = store
        self.recorder = recorder
        self.now = now
        self.phoneReachable = phoneReachable
    }

    /// Reads the store: the workout in progress, the routines and the names of their exercises.
    public func load() async {
        guard let opened = store.open() else {
            (active, routines, names) = (nil, [], [:])
            return
        }
        let active = try? await opened.logger.activeWorkout()
        let routines = (try? await opened.logger.routines()) ?? []
        let ids =
            routines.flatMap(\.payload.exercises).compactMap { UUID(uuidString: $0.exerciseId) }
            + (active?.exercises.compactMap(\.exerciseId) ?? [])
        let names = await opened.catalog.names(resolving: ids)
        // A read that resumes after the session ended belongs to it: it must not show in the next one.
        guard opened.ticket.isCurrent else { return }
        (self.active, self.routines, self.names) = (active, routines, names)
    }

    /// The session ended (the wipe): forgets everything shown, so a relinked Watch starts from its own store.
    public func reset() {
        (active, routines, names, restEnds, finished, failed) = (nil, [], [:], nil, nil, false)
    }

    /// Syncs (when the API can be reached), carries out a finish the sync brought (e.g. from the iPhone), then reads
    /// the store.
    public func refresh() async {
        await store.sync()
        let recorder = recorder
        await change { logger, ticket in try await logger.settleOnWatch(recorder: recorder, ticket: ticket) }
    }

    /// A message from the mirroring iPhone: its set changes, a finish, or the workout a session it started records.
    public func receive(_ message: MirroredWorkoutMessage) async {
        let recorder = recorder
        await change { logger, ticket in try await logger.receiveOnWatch(message, recorder: recorder, ticket: ticket) }
    }

    public func name(of exercise: LoggedExercise) -> String? { exercise.exerciseId.flatMap { names[$0] } }

    /// Starts a workout from the routine, with its workout session: mirrored when the iPhone is reachable.
    public func start(_ routine: SyncItem<RoutineData>) async {
        guard active == nil else { return }
        let recorder = recorder
        let recording = HealthSaveAuthority.watchStart(phoneReachable: phoneReachable())
        await exclusive { logger, ticket in
            _ = try await logger.startOnWatch(
                title: routine.payload.name, routine: routine, recording: recording, recorder: recorder,
                ticket: ticket)
        }
    }

    /// Checks a set off with the weight and reps dialled in, and starts the rest.
    public func complete(_ set: LoggedSet, weightKg: Double?, reps: Int?, in exercise: LoggedExercise) async {
        var data = set.data
        (data.weightKg, data.reps, data.completedAt) = (weightKg, reps, now())
        if let active { restEnds = now().addingTimeInterval(active.rest(for: exercise, routines: routines)) }
        await change { logger, _ in try await logger.updateSet(set.id, data) }
    }

    /// Adds a set to the exercise, with its last set's values.
    public func addSet(to exercise: LoggedExercise) async {
        await change { logger, _ in _ = try await logger.addSet(to: exercise.id) }
    }

    /// Moves the end of the running rest, e.g. by ±15 s.
    public func extendRest(by seconds: TimeInterval) {
        guard let restEnds else { return }
        self.restEnds = max(now(), restEnds.addingTimeInterval(seconds))
    }

    public func skipRest() { restEnds = nil }

    /// Ends the workout and its session (which saves it to Health), shows the summary and syncs.
    public func finish() async {
        guard let id = active?.id else { return }
        let recorder = recorder
        let session = store.generation.ticket
        await exclusive { logger, ticket in
            try await logger.finishOnWatch(id, recorder: recorder, ticket: ticket)
            let finished = try? await logger.workout(id)
            // A finish that resumes after the session ended must not bring its summary back.
            ticket.ifCurrent { (self.restEnds, self.finished) = (nil, finished) }
        }
        guard session.isCurrent else { return }
        await refresh()
    }

    /// Deletes the workout and drops its session without saving anything to Health.
    public func discard() async {
        guard let id = active?.id else { return }
        let recorder = recorder
        await exclusive { logger, ticket in
            recorder.discard()
            try await logger.discard(id)
            ticket.ifCurrent { self.restEnds = nil }
        }
    }

    /// Runs a start, finish or discard unless one is already running.
    private func exclusive(_ write: (WorkoutLogger, SessionTicket) async throws -> Void) async {
        guard !isBusy else { return }
        isBusy = true
        defer { isBusy = false }
        await change(write)
    }

    /// Runs `write` in the open store's session; once that session ended, its outcome shows nowhere.
    private func change(_ write: (WorkoutLogger, SessionTicket) async throws -> Void) async {
        guard let opened = store.open() else { return }
        let failed: Bool
        do {
            try await write(opened.logger, opened.ticket)
            failed = false
        } catch {
            failed = true
        }
        guard opened.ticket.isCurrent else { return }
        self.failed = failed
        await mirror(opened.logger)
        await load()
    }

    /// Hands the iPhone the workout changes it may not have yet, while a session records one.
    private func mirror(_ logger: WorkoutLogger) async {
        guard recorder.isRecording, recorder.workoutId != nil, let message = try? await logger.outgoingMessage(),
            !message.changes.isEmpty
        else { return }
        await recorder.send(message)
    }
}
