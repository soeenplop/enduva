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
    /// Each exercise's sets in its latest finished workout, by catalog exercise id: the "previous" values.
    private(set) var previous: [UUID: [WorkoutSetData]] = [:]
    /// When the running rest ends; nil without one.
    private(set) var restEnds: Date?
    /// The workout just finished, for the summary.
    var finished: LoggedWorkout?

    @ObservationIgnored let logger: WorkoutLogger
    /// Weight and reps typed into a set row but not saved yet, by set id. Actions that read or copy sets save them
    /// first (`saveDrafts`), so they never work on stale values.
    @ObservationIgnored private var drafts: [UUID: (weightKg: Double?, reps: Int?)] = [:]
    /// The latest draft save; the next one, and every action waiting for drafts, runs after it.
    @ObservationIgnored private var savingDrafts: Task<Void, Never>?
    @ObservationIgnored let catalog: ExerciseCatalog
    /// Sends the outbox and pulls; returns once the sync is done or gave up (offline).
    @ObservationIgnored private let sync: @MainActor () async -> Void
    /// Shows the running workout as a Live Activity, or ends it with nil (`WorkoutLiveActivity`).
    @ObservationIgnored private let liveActivity: @MainActor (WorkoutActivityContent?) -> Void
    /// The iPhone's saves to Apple Health (task 2.9); nil: nothing goes to Health (fixtures, tests).
    @ObservationIgnored private let health: (any PhoneHealthSaving)?
    /// A settle in progress: the next one waits for the next refresh instead of saving the same workout twice.
    @ObservationIgnored private var settling = false
    /// The Watch of a mirrored workout (task 2.9); nil: phone-only.
    @ObservationIgnored private let mirror: (any WorkoutMirroring)?
    /// Loads started, and the latest one whose results were applied (`load`).
    @ObservationIgnored private var loads = 0
    @ObservationIgnored private var appliedLoad = 0

    init(
        logger: WorkoutLogger, catalog: ExerciseCatalog, sync: @escaping @MainActor () async -> Void,
        liveActivity: @escaping @MainActor (WorkoutActivityContent?) -> Void = { _ in },
        health: (any PhoneHealthSaving)? = nil, mirror: (any WorkoutMirroring)? = nil
    ) {
        self.logger = logger
        self.catalog = catalog
        self.sync = sync
        self.liveActivity = liveActivity
        self.health = health
        self.mirror = mirror
    }

    /// Reloads everything from the store. Loads overlap (a background refresh and a change's own load), so one that
    /// started before the latest applied load drops its results: an older read never overwrites a newer one, e.g.
    /// shows a just-finished workout as running again.
    func load() async {
        loads += 1
        let ticket = loads
        let active = try? await logger.activeWorkout()
        var previous: [UUID: [WorkoutSetData]] = [:]
        for id in active?.exercises.compactMap(\.exerciseId) ?? [] where previous[id] == nil {
            previous[id] = try? await logger.previousSets(of: id)
        }
        let history = (try? await logger.history()) ?? []
        let routines = (try? await logger.routines()) ?? []
        let names = await catalog.names()
        guard ticket > appliedLoad else { return }
        appliedLoad = ticket
        (self.active, self.previous, self.history, self.routines, self.names) =
            (active, previous, history, routines, names)
        showLiveActivity()
    }

    /// Hands the workout in progress, or none, to the Live Activity.
    private func showLiveActivity() {
        liveActivity(active.map { WorkoutActivityContent($0, names: names, restEnds: restEnds) })
    }

    /// Syncs, carries out the iPhone's Health saves (a phone-only workout, a takeover after the Watch reported its
    /// recording lost, the reconciliation of duplicates), then shows what the server has (e.g. a workout logged on
    /// another device).
    func refresh() async {
        await sync()
        await settleHealth()
        await load()
    }

    private func settleHealth() async {
        guard let health, !settling else { return }
        settling = true
        defer { settling = false }
        try? await logger.settleOnPhone(health: health)
    }

    func name(of exercise: LoggedExercise) -> String? { exercise.exerciseId.flatMap { names[$0] } }

    /// The catalog exercises of the finished workouts, most recently done first: the ones with progress to show.
    var loggedExercises: [UUID] {
        var seen = Set<UUID>()
        return history.flatMap(\.exercises).filter { $0.sets.contains(where: \.isCompleted) }
            .compactMap(\.exerciseId).filter { seen.insert($0).inserted }
    }

    /// The exercise's per-workout bests and records over the finished workouts on this device.
    func progress(of exerciseId: UUID) -> ExerciseProgress {
        ExerciseProgress(exerciseId: exerciseId, history: history)
    }

    /// Starts a workout: mirrored when a paired Watch can be woken (it records and saves), phone-only otherwise (the
    /// iPhone saves it to Health when it ends).
    func start(_ routine: SyncItem<RoutineData>?, title: String) async {
        var recording = HealthSaveAuthority.phoneStart(watchAvailable: mirror?.isWatchAvailable ?? false)
        if recording == .mirroredFromPhone, await mirror?.wakeWatch() != true { recording = .phoneOnly }
        await change {
            _ = try await $0.start(title: routine?.payload.name ?? title, routine: routine, recording: recording)
        }
    }

    func add(_ exercise: ExerciseInfo) async {
        guard let id = active?.id else { return }
        await catalog.remember([exercise])
        await change { _ = try await $0.addExercise(exercise.id, to: id) }
    }

    func remove(_ exercise: LoggedExercise) async { await change { try await $0.removeExercise(exercise.id) } }
    func addSet(to exercise: LoggedExercise) async {
        await saveDrafts()
        await change { _ = try await $0.addSet(to: exercise.id) }
    }
    func remove(_ set: LoggedSet) async { await change { try await $0.removeSet(set.id) } }

    /// Notes the weight and reps typed into a set row, replacing its earlier draft; typed back to the stored values,
    /// the set has none. Saved on focus loss or before the next action.
    func draft(_ set: LoggedSet, weightKg: Double?, reps: Int?) {
        let unchanged = weightKg == set.data.weightKg && reps == set.data.reps
        drafts[set.id] = unchanged ? nil : (weightKg, reps)
    }

    /// Saves every typed weight and reps onto the set as the store has it now. Joins a save already running (e.g.
    /// from focus loss), so a caller never proceeds before it is written.
    func saveDrafts() async {
        let previous = savingDrafts
        let task = Task {
            await previous?.value
            await writeDrafts()
        }
        savingDrafts = task
        await task.value
    }

    private func writeDrafts() async {
        let pending = drafts
        drafts = [:]
        for (id, typed) in pending {
            guard let set = active?.sets.first(where: { $0.id == id }) else { continue }
            var data = set.data
            (data.weightKg, data.reps) = (typed.weightKg, typed.reps)
            guard data != set.data else { continue }
            await change { try await $0.updateSet(id, data) }
        }
    }

    /// Saves a set with all its values, typed ones included.
    func update(_ set: LoggedSet, _ data: WorkoutSetData) async {
        drafts[set.id] = nil
        guard data != set.data else { return }
        await change { try await $0.updateSet(set.id, data) }
    }

    /// Saves a set; checking it off starts the rest timer.
    func save(_ set: LoggedSet, _ data: WorkoutSetData, in exercise: LoggedExercise) async {
        if !set.isCompleted, data.completedAt != nil { startRest(rest(for: exercise)) }
        await update(set, data)
    }

    /// The sets of `exercise`'s catalog exercise in the last finished workout.
    func previousSets(of exercise: LoggedExercise) -> [WorkoutSetData] {
        exercise.exerciseId.flatMap { previous[$0] } ?? []
    }

    func startRest(_ duration: TimeInterval) {
        restEnds = .now.addingTimeInterval(duration)
        showLiveActivity()
    }

    /// Moves the end of the running rest, e.g. by ±15 s.
    func extendRest(by seconds: TimeInterval) {
        guard let restEnds else { return }
        self.restEnds = max(.now, restEnds.addingTimeInterval(seconds))
        showLiveActivity()
    }

    func skipRest() {
        restEnds = nil
        showLiveActivity()
    }

    /// The rest the workout's routine sets for this exercise, or the default.
    func rest(for exercise: LoggedExercise) -> TimeInterval {
        active?.rest(for: exercise, routines: routines) ?? LoggedWorkout.defaultRest
    }

    /// Ends the workout and returns it as finished, for the summary.
    func finish() async -> LoggedWorkout? {
        await saveDrafts()
        guard let id = active?.id else { return nil }
        let mirror = active?.workout.recordingMode == .mirrored ? self.mirror : nil
        let attach = active?.workout.source == .ios ? id : nil
        // The Watch ends its session with this end time and saves: now if connected, otherwise once the queued finish
        // (or its next sync) reaches it. The message is captured in the same step as the finish, so no sync (one
        // already in flight included) can push it out of the outbox first, and it carries the attach, so a Watch that
        // never got the first one still binds its session: a Watch without API access needs nothing else.
        await change { logger in
            if let mirror {
                mirror.queue(try await logger.finish(id, message: attach))
            } else {
                try await logger.finish(id)
            }
        }
        restEnds = nil
        finished = history.first { $0.id == id }
        return finished
    }

    func discard() async {
        drafts = [:]
        guard let id = active?.id else { return }
        await change { try await $0.discard(id) }
        restEnds = nil
    }

    /// Writes locally, shows the result at once, then syncs in the background.
    private func change(_ write: (WorkoutLogger) async throws -> Void) async {
        do {
            try await write(logger)
            failed = false
        } catch {
            failed = true
        }
        // Loaded first: a workout just created is the one to hand the Watch (and attach to its session).
        await load()
        await mirrorActive()
        Task { await refresh() }
    }

    // MARK: Mirrored workouts (task 2.9)

    /// Hands the Watch the changes of a mirrored workout; one the iPhone started also tells a session the Watch just
    /// started which workout it records. Repeats are harmless: the Watch adopts each change once.
    func mirrorActive() async {
        guard let mirror, let workout = active, workout.workout.recordingMode == .mirrored,
            let message = try? await logger.outgoingMessage(attach: workout.workout.source == .ios ? workout.id : nil)
        else { return }
        await mirror.send(message)
    }

    /// The Watch's changes: its sets, its finish and its Health outcome.
    func receive(_ message: MirroredWorkoutMessage) async {
        _ = try? await logger.adopt(message)
        await load()
    }

    /// "Health save pending": the Watch saves this workout, but its outcome hasn't arrived, and the user hasn't saved
    /// it from the iPhone yet.
    func isHealthSavePending(_ workout: LoggedWorkout) -> Bool {
        health != nil && HealthSaveAuthority.phoneAction(for: workout.workout) == .pending
            && workout.workout.healthkitWorkoutUuid == nil
    }

    /// "Save to Health from iPhone", after the user confirmed the warning.
    func saveToHealthFromPhone(_ workout: LoggedWorkout) async {
        guard let health else { return }
        await change { try await $0.saveFromPhone(workout.id, health: health) }
    }
}
