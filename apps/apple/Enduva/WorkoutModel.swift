import EnduvaKit
import Foundation
import Observation

/// The strength screens' state: the workout in progress, the history, the routines and the exercise names. Every
/// change is written to the sync store first (offline-first) and then sent with a sync that doesn't block the UI.
@MainActor @Observable
final class WorkoutModel {
    private(set) var active: LoggedWorkout?
    private(set) var history: [LoggedWorkout] = []
    private(set) var routines: [SyncItem<RoutineData>] = []
    private(set) var names: [UUID: String] = [:]
    /// A change the store refused; shown until the next one succeeds.
    private(set) var failed = false

    @ObservationIgnored let logger: WorkoutLogger
    @ObservationIgnored let catalog: ExerciseCatalog
    /// Sends the outbox and pulls; returns once the sync is done or gave up (offline).
    @ObservationIgnored private let sync: @MainActor () async -> Void

    init(logger: WorkoutLogger, catalog: ExerciseCatalog, sync: @escaping @MainActor () async -> Void) {
        self.logger = logger
        self.catalog = catalog
        self.sync = sync
    }

    func load() async {
        active = try? await logger.activeWorkout()
        history = (try? await logger.history()) ?? []
        routines = (try? await logger.routines()) ?? []
        names = await catalog.names()
    }

    /// Syncs, then shows what the server has (e.g. a workout logged on another device).
    func refresh() async {
        await sync()
        await load()
    }

    func name(of exercise: LoggedExercise) -> String? { exercise.exerciseId.flatMap { names[$0] } }

    func start(_ routine: SyncItem<RoutineData>?, title: String) async {
        await change { _ = try await $0.start(title: routine?.payload.name ?? title, routine: routine) }
    }

    func add(_ exercise: ExerciseInfo) async {
        guard let id = active?.id else { return }
        await catalog.remember([exercise])
        await change { _ = try await $0.addExercise(exercise.id, to: id) }
    }

    func remove(_ exercise: LoggedExercise) async { await change { try await $0.removeExercise(exercise.id) } }
    func addSet(to exercise: LoggedExercise) async { await change { _ = try await $0.addSet(to: exercise.id) } }
    func remove(_ set: LoggedSet) async { await change { try await $0.removeSet(set.id) } }

    func update(_ set: LoggedSet, _ data: WorkoutSetData) async {
        guard data != set.data else { return }
        await change { try await $0.updateSet(set.id, data) }
    }

    func toggle(_ set: LoggedSet) async { await change { try await $0.setCompleted(set.id, !set.isCompleted) } }

    /// Ends the workout and returns it as finished, for the summary.
    func finish() async -> LoggedWorkout? {
        guard let id = active?.id else { return nil }
        await change { try await $0.finish(id) }
        return history.first { $0.id == id }
    }

    func discard() async {
        guard let id = active?.id else { return }
        await change { try await $0.discard(id) }
    }

    /// Writes locally, shows the result at once, then syncs in the background.
    private func change(_ write: (WorkoutLogger) async throws -> Void) async {
        do {
            try await write(logger)
            failed = false
        } catch {
            failed = true
        }
        await load()
        Task { await refresh() }
    }
}
