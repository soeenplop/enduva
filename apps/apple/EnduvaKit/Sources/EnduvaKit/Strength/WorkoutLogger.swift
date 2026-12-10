import Foundation

/// Logs strength workouts on this device: every change goes to the sync store and its outbox (offline-first,
/// ADR-0004) and is sent with the next sync. A child is always created after its parent, so the push sends the
/// parent first.
public struct WorkoutLogger: Sendable {
    let engine: SyncEngine
    let now: @Sendable () -> Date
    let timeZone: @Sendable () -> TimeZone
    /// The Health save decisions of this account's workouts, one at a time per workout (`WorkoutLogger+Phone`).
    let healthSaves = KeyedSerial<UUID>()

    public init(
        engine: SyncEngine, now: @escaping @Sendable () -> Date = Date.init,
        timeZone: @escaping @Sendable () -> TimeZone = { .current }
    ) {
        self.engine = engine
        self.now = now
        self.timeZone = timeZone
    }

    // MARK: Workouts

    /// Starts a workout, empty or with a routine's exercises and target sets (not yet done). `recording` says which
    /// device logs it and which one saves it to Apple Health.
    @discardableResult
    public func start(
        title: String, routine: SyncItem<RoutineData>? = nil, recording: WorkoutRecording = .phone
    ) async throws -> UUID {
        let workout = WorkoutData(
            routineId: routine?.id.wire, title: title, startedAt: now(), timeZone: timeZone().identifier,
            source: recording.source, recordingMode: recording.mode, healthkitSaveOwner: recording.saveOwner,
            healthkitStatus: recording.status)
        let id = try await engine.create(WorkoutEntity.self, workout)
        for (index, planned) in (routine?.payload.exercises ?? []).enumerated() {
            let exercise = try await engine.createWorkoutExercise(
                WorkoutExerciseData(
                    workoutId: id.wire, exerciseId: planned.exerciseId, sortOrder: index,
                    supersetGroup: planned.supersetGroup, notes: planned.notes))
            for (setIndex, target) in planned.sets.enumerated() {
                try await engine.createWorkoutSet(
                    WorkoutSetData(
                        workoutExerciseId: exercise.wire, sortOrder: setIndex, kind: target.kind,
                        weightKg: target.weightKg, reps: target.reps, durationS: target.durationS,
                        distanceM: target.distanceM, rpe: target.rpe))
            }
        }
        return id
    }

    /// Ends the workout now.
    public func finish(_ id: UUID) async throws {
        guard var workout = try await engine.item(WorkoutEntity.self, id: id)?.payload else {
            throw SyncStoreError.notFound
        }
        workout.endedAt = now()
        try await engine.update(WorkoutEntity.self, id: id, workout)
    }

    /// Stores what the workout session recorded: the Apple Health outcome and the heart rate and energy summary.
    public func recordHealth(_ id: UUID, _ health: RecordedHealth) async throws {
        guard var workout = try await engine.item(WorkoutEntity.self, id: id)?.payload else {
            throw SyncStoreError.notFound
        }
        workout.healthkitStatus = health.status
        workout.healthkitWorkoutUuid = health.workoutUUID?.wire
        workout.avgHeartRate = health.avgHeartRate
        workout.maxHeartRate = health.maxHeartRate
        workout.energyKcal = health.energyKcal
        try await engine.update(WorkoutEntity.self, id: id, workout)
    }

    /// Deletes the workout with its exercises and sets.
    public func discard(_ id: UUID) async throws {
        guard let workout = try await workout(id) else { return }
        for exercise in workout.exercises { try await delete(exercise) }
        try await engine.delete(WorkoutEntity.self, id: id)
    }

    // MARK: Exercises and sets

    /// Adds a catalog exercise at the end, with one empty set.
    @discardableResult
    public func addExercise(_ exerciseId: UUID, to workoutId: UUID) async throws -> UUID {
        // After the highest sort order, not the count: a removed exercise leaves a gap.
        let last = try await workout(workoutId)?.exercises.map(\.data.sortOrder).max() ?? -1
        let id = try await engine.createWorkoutExercise(
            WorkoutExerciseData(workoutId: workoutId.wire, exerciseId: exerciseId.wire, sortOrder: last + 1))
        try await addSet(to: id)
        return id
    }

    public func removeExercise(_ id: UUID) async throws {
        guard let exercise = try await exercise(id) else { return }
        try await delete(exercise)
    }

    /// Adds a set at the end, with the last set's kind, weight and reps, or a normal empty set.
    @discardableResult
    public func addSet(to exerciseId: UUID) async throws -> UUID {
        let sets = try await sets(of: exerciseId)
        let last = sets.last?.data
        return try await engine.createWorkoutSet(
            WorkoutSetData(
                workoutExerciseId: exerciseId.wire, sortOrder: (sets.map(\.data.sortOrder).max() ?? -1) + 1,
                kind: last?.kind == .warmup ? .warmup : .normal, weightKg: last?.weightKg, reps: last?.reps,
                durationS: last?.durationS, distanceM: last?.distanceM))
    }

    /// Replaces a set's values (weight, reps, RPE, RIR, kind or done).
    public func updateSet(_ id: UUID, _ data: WorkoutSetData) async throws {
        try await engine.updateWorkoutSet(id, data)
    }

    /// Marks a set done now, or not done.
    public func setCompleted(_ id: UUID, _ completed: Bool) async throws {
        try await engine.completeWorkoutSet(id, at: completed ? now() : nil)
    }

    public func removeSet(_ id: UUID) async throws {
        try await engine.delete(WorkoutSetEntity.self, id: id)
    }

    private func delete(_ exercise: LoggedExercise) async throws {
        for set in exercise.sets { try await engine.delete(WorkoutSetEntity.self, id: set.id) }
        try await engine.delete(WorkoutExerciseEntity.self, id: exercise.id)
    }

    private func exercise(_ id: UUID) async throws -> LoggedExercise? {
        guard let item = try await engine.item(WorkoutExerciseEntity.self, id: id) else { return nil }
        return LoggedExercise(id: id, data: item.payload, sets: try await sets(of: id))
    }

    private func sets(of exerciseId: UUID) async throws -> [LoggedSet] {
        try await engine.items(WorkoutSetEntity.self)
            .filter { $0.payload.workoutExerciseId.refers(to: exerciseId) }
            .map { LoggedSet(id: $0.id, data: $0.payload) }
            .sorted { $0.data.sortOrder < $1.data.sortOrder }
    }
}

// Validate the live parent chain on the sync actor in the same turn as the write.
private extension SyncEngine {
    func createWorkoutExercise(_ data: WorkoutExerciseData) throws -> UUID {
        try requireWorkout(data.workoutId)
        return try create(WorkoutExerciseEntity.self, data)
    }

    @discardableResult
    func createWorkoutSet(_ data: WorkoutSetData) throws -> UUID {
        try requireWorkoutExercise(data.workoutExerciseId)
        return try create(WorkoutSetEntity.self, data)
    }

    func updateWorkoutSet(_ id: UUID, _ data: WorkoutSetData) throws {
        try requireWorkoutExercise(data.workoutExerciseId)
        try update(WorkoutSetEntity.self, id: id, data)
    }

    func completeWorkoutSet(_ id: UUID, at date: Date?) throws {
        guard var data = try item(WorkoutSetEntity.self, id: id)?.payload else {
            throw SyncStoreError.notFound
        }
        data.completedAt = date
        try updateWorkoutSet(id, data)
    }

    func requireWorkout(_ wireID: String) throws {
        guard let id = UUID(uuidString: wireID), try rowState(WorkoutEntity.self, id: id) == .live else {
            throw SyncStoreError.notFound
        }
    }

    func requireWorkoutExercise(_ wireID: String) throws {
        guard let id = UUID(uuidString: wireID), let exercise = try item(WorkoutExerciseEntity.self, id: id) else {
            throw SyncStoreError.notFound
        }
        try requireWorkout(exercise.payload.workoutId)
    }
}
