import Foundation

/// A workout with its exercises and sets as the logging screen shows them, in their sort order.
public struct LoggedWorkout: Sendable, Identifiable {
    public let id: UUID
    public let workout: WorkoutData
    public let exercises: [LoggedExercise]

    public init(id: UUID, workout: WorkoutData, exercises: [LoggedExercise]) {
        self.id = id
        self.workout = workout
        self.exercises = exercises
    }

    public var isFinished: Bool { workout.endedAt != nil }

    /// Every set of the workout.
    public var sets: [LoggedSet] { exercises.flatMap(\.sets) }

    /// Where the user is: the first exercise with a set not checked off, else the last one, with the index of its
    /// first open set (nil when every set is done). Nil without exercises.
    public var current: (exercise: LoggedExercise, openSet: Int?)? {
        guard let exercise = exercises.first(where: { $0.sets.contains { !$0.isCompleted } }) ?? exercises.last
        else { return nil }
        return (exercise, exercise.sets.firstIndex { !$0.isCompleted })
    }

    /// The rest after a set when the routine names none.
    public static let defaultRest: TimeInterval = 90

    /// The rest after a set of `exercise`: what the workout's routine sets for its catalog exercise, or the default.
    public func rest(for exercise: LoggedExercise, routines: [SyncItem<RoutineData>]) -> TimeInterval {
        let routineId = workout.routineId.flatMap(UUID.init(uuidString:))
        let routine = routines.first { $0.id == routineId }
        let planned = routine?.payload.exercises.first { UUID(uuidString: $0.exerciseId) == exercise.exerciseId }
        return planned?.restS.map(TimeInterval.init) ?? Self.defaultRest
    }
}

public struct LoggedExercise: Sendable, Identifiable {
    public let id: UUID
    public let data: WorkoutExerciseData
    public let sets: [LoggedSet]

    public init(id: UUID, data: WorkoutExerciseData, sets: [LoggedSet]) {
        self.id = id
        self.data = data
        self.sets = sets
    }

    /// The catalog exercise's id.
    public var exerciseId: UUID? { UUID(uuidString: data.exerciseId) }
}

public struct LoggedSet: Sendable, Identifiable {
    public let id: UUID
    public let data: WorkoutSetData

    public init(id: UUID, data: WorkoutSetData) {
        self.id = id
        self.data = data
    }

    public var isCompleted: Bool { data.completedAt != nil }
}

/// What the summary after a workout shows (the volume rules of `@enduva/domain`'s `strength/sets`).
public struct WorkoutSummary: Sendable, Equatable {
    public let duration: TimeInterval
    /// Weight × reps over the completed sets that aren't warm-ups, in kg.
    public let volumeKg: Double
    public let completedSets: Int
    public let exercises: Int

    public init(_ workout: LoggedWorkout, now: Date = Date()) {
        duration = max(0, (workout.workout.endedAt ?? now).timeIntervalSince(workout.workout.startedAt))
        let working = workout.sets.map(\.data).filter(Self.isWorkingSet)
        volumeKg = working.reduce(0) { $0 + Self.volumeKg($1) }
        completedSets = workout.sets.filter(\.isCompleted).count
        exercises = workout.exercises.filter { $0.sets.contains(where: \.isCompleted) }.count
    }

    /// Completed and not a warm-up: counts towards volume.
    static func isWorkingSet(_ set: WorkoutSetData) -> Bool { set.completedAt != nil && set.kind != .warmup }

    /// Weight × reps; 0 when either is missing or not positive.
    static func volumeKg(_ set: WorkoutSetData) -> Double {
        guard let weight = set.weightKg, let reps = set.reps, weight > 0, reps > 0 else { return 0 }
        return weight * Double(reps)
    }
}
