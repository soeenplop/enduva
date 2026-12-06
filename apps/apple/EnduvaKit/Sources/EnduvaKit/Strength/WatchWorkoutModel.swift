import Foundation
import Observation

/// The Watch's strength logging (task 2.8b), without its views: the routines to start from, the Watch-only workout in
/// progress with its workout session, the rest after each set, and the finished workout for the summary. Every change
/// is written to the Watch's own store first; a finished workout is synced right away, everything else with the next
/// sync (app activation), so logging works with the phone off and without a network.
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

    public init(
        store: WatchStrengthStore, recorder: any WorkoutSessionRecorder, now: @escaping () -> Date = Date.init
    ) {
        self.store = store
        self.recorder = recorder
        self.now = now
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

    /// Syncs (when the API can be reached), then reads the store.
    public func refresh() async {
        await store.sync()
        await load()
    }

    public func name(of exercise: LoggedExercise) -> String? { exercise.exerciseId.flatMap { names[$0] } }

    /// Starts a Watch-only workout from the routine, with its workout session.
    public func start(_ routine: SyncItem<RoutineData>) async {
        guard active == nil else { return }
        let recorder = recorder
        await exclusive {
            _ = try await $0.startOnWatch(title: routine.payload.name, routine: routine, recorder: recorder)
        }
    }

    /// Checks a set off with the weight and reps dialled in, and starts the rest.
    public func complete(_ set: LoggedSet, weightKg: Double?, reps: Int?, in exercise: LoggedExercise) async {
        var data = set.data
        (data.weightKg, data.reps, data.completedAt) = (weightKg, reps, now())
        if let active { restEnds = now().addingTimeInterval(active.rest(for: exercise, routines: routines)) }
        await change { try await $0.updateSet(set.id, data) }
    }

    /// Adds a set to the exercise, with its last set's values.
    public func addSet(to exercise: LoggedExercise) async {
        await change { _ = try await $0.addSet(to: exercise.id) }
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
        await exclusive {
            try await $0.finishOnWatch(id, recorder: recorder)
            self.restEnds = nil
            self.finished = try? await $0.workout(id)
        }
        await refresh()
    }

    /// Deletes the workout and drops its session without saving anything to Health.
    public func discard() async {
        guard let id = active?.id else { return }
        let recorder = recorder
        await exclusive {
            recorder.discard()
            try await $0.discard(id)
            self.restEnds = nil
        }
    }

    /// Runs a start, finish or discard unless one is already running.
    private func exclusive(_ write: (WorkoutLogger) async throws -> Void) async {
        guard !isBusy else { return }
        isBusy = true
        defer { isBusy = false }
        await change(write)
    }

    private func change(_ write: (WorkoutLogger) async throws -> Void) async {
        guard let logger = store.open()?.logger else { return }
        do {
            try await write(logger)
            failed = false
        } catch {
            failed = true
        }
        await load()
    }
}
