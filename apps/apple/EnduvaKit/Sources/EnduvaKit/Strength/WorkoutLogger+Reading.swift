import Foundation

extension WorkoutLogger {
    /// One workout with its live exercises and sets, or nil when it doesn't exist (or is deleted).
    public func workout(_ id: UUID) async throws -> LoggedWorkout? {
        guard let item = try await engine.item(WorkoutEntity.self, id: id) else { return nil }
        return try await assemble([item]).first
    }

    /// The workout in progress on this account (not ended), the latest if there are several.
    /// Unfinished web uploads (`source == .web` with `endedAt == nil`) are multi-batch uploads in progress, never
    /// live sessions for Apple devices to resume.
    public func activeWorkout() async throws -> LoggedWorkout? {
        let open = try await engine.items(WorkoutEntity.self).filter {
            $0.payload.endedAt == nil && $0.payload.source != .web
        }
        guard let latest = open.max(by: { $0.payload.startedAt < $1.payload.startedAt }) else { return nil }
        return try await assemble([latest]).first
    }

    /// The finished workouts, newest first.
    public func history() async throws -> [LoggedWorkout] {
        let finished = try await engine.items(WorkoutEntity.self).filter { $0.payload.endedAt != nil }
            .sorted { $0.payload.startedAt > $1.payload.startedAt }
        return try await assemble(finished)
    }

    /// The sets of `exerciseId` in the latest finished workout that has it: the "previous" values shown while logging.
    public func previousSets(of exerciseId: UUID) async throws -> [WorkoutSetData] {
        for workout in try await history() {
            if let exercise = workout.exercises.first(where: { $0.exerciseId == exerciseId }) {
                return exercise.sets.map(\.data)
            }
        }
        return []
    }

    /// The live routines, by sort order then name.
    public func routines() async throws -> [SyncItem<RoutineData>] {
        try await engine.items(RoutineEntity.self).sorted {
            ($0.payload.sortOrder ?? 0, $0.payload.name) < ($1.payload.sortOrder ?? 0, $1.payload.name)
        }
    }

    /// Joins workouts with their exercises and sets, each in sort order. Children of another workout are skipped.
    private func assemble(_ workouts: [SyncItem<WorkoutData>]) async throws -> [LoggedWorkout] {
        guard !workouts.isEmpty else { return [] }
        let exercises = Dictionary(grouping: try await engine.items(WorkoutExerciseEntity.self)) {
            UUID(uuidString: $0.payload.workoutId)
        }
        let sets = Dictionary(grouping: try await engine.items(WorkoutSetEntity.self)) {
            UUID(uuidString: $0.payload.workoutExerciseId)
        }
        return workouts.map { workout in
            let children = (exercises[workout.id] ?? []).sorted { $0.payload.sortOrder < $1.payload.sortOrder }
            return LoggedWorkout(
                id: workout.id, workout: workout.payload,
                exercises: children.map { exercise in
                    LoggedExercise(
                        id: exercise.id, data: exercise.payload,
                        sets: (sets[exercise.id] ?? []).sorted { $0.payload.sortOrder < $1.payload.sortOrder }
                            .map { LoggedSet(id: $0.id, data: $0.payload) })
                })
        }
    }
}
