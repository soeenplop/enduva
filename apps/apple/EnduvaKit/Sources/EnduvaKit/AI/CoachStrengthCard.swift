import EnduvaAPIClient
import Foundation

// The strength cards of the coach chat (#86 phase 2, ADR-0011): a finished workout and a routine.

/// Equal sets in a row, e.g. 3 × 8 · 80 kg; nil where a value isn't set.
public struct CoachSets: Equatable, Sendable {
    public var count: Int
    /// `normal`, `warmup`, `drop` or `failure`.
    public var kind: String
    public var reps: Int?
    /// The upper end of a rep range from `reps`, in a routine.
    public var repsMax: Int?
    public var weightKg: Double?
    public var durationS: Double?
    public var distanceM: Double?

    public init(
        count: Int, kind: String = "normal", reps: Int? = nil, repsMax: Int? = nil, weightKg: Double? = nil,
        durationS: Double? = nil, distanceM: Double? = nil
    ) {
        self.count = count
        self.kind = kind
        self.reps = reps
        self.repsMax = repsMax
        self.weightKg = weightKg
        self.durationS = durationS
        self.distanceM = distanceM
    }
}

/// An exercise of a workout or routine card.
public struct CoachCardExercise: Equatable, Sendable {
    /// Nil: the exercise was deleted.
    public var name: String?
    /// Seconds of rest after each set, in a routine.
    public var restS: Double?
    public var sets: [CoachSets]

    public init(name: String?, restS: Double? = nil, sets: [CoachSets]) {
        self.name = name
        self.restS = restS
        self.sets = sets
    }
}

/// A finished strength workout the coach logged, changed or removed.
public struct CoachWorkoutCard: Equatable, Sendable {
    public var workoutId: UUID
    public var title: String
    /// The local day it started, `YYYY-MM-DD`.
    public var date: String
    public var durationMin: Double
    /// Weight × reps of the completed working sets.
    public var volumeKg: Double
    public var rpe: Double?
    public var exercises: [CoachCardExercise]

    public init(
        workoutId: UUID, title: String, date: String, durationMin: Double, volumeKg: Double, rpe: Double? = nil,
        exercises: [CoachCardExercise]
    ) {
        self.workoutId = workoutId
        self.title = title
        self.date = date
        self.durationMin = durationMin
        self.volumeKg = volumeKg
        self.rpe = rpe
        self.exercises = exercises
    }
}

/// A routine the coach created, changed or removed, with its target sets.
public struct CoachRoutineCard: Equatable, Sendable {
    public var routineId: UUID
    public var name: String
    public var exercises: [CoachCardExercise]

    public init(routineId: UUID, name: String, exercises: [CoachCardExercise]) {
        self.routineId = routineId
        self.name = name
        self.exercises = exercises
    }
}

extension APICoachSource {
    static func workout(_ workout: Components.Schemas.CoachWorkoutCard) -> CoachWorkoutCard? {
        guard let id = UUID(uuidString: workout.workoutId) else { return nil }
        return CoachWorkoutCard(
            workoutId: id, title: workout.title, date: workout.date, durationMin: workout.durationMin,
            volumeKg: workout.volumeKg, rpe: workout.rpe,
            exercises: workout.exercises.map { exercise in
                CoachCardExercise(
                    name: exercise.name,
                    sets: exercise.sets.map {
                        CoachSets(
                            count: $0.count, kind: $0.kind, reps: $0.reps.map { Int($0) }, weightKg: $0.weightKg,
                            durationS: $0.durationS, distanceM: $0.distanceM)
                    })
            })
    }

    static func routine(_ routine: Components.Schemas.CoachRoutineCard) -> CoachRoutineCard? {
        guard let id = UUID(uuidString: routine.routineId) else { return nil }
        return CoachRoutineCard(
            routineId: id, name: routine.name,
            exercises: routine.exercises.map { exercise in
                CoachCardExercise(
                    name: exercise.name, restS: exercise.restS,
                    sets: exercise.sets.map {
                        CoachSets(
                            count: $0.count, kind: $0.kind, reps: $0.reps.map { Int($0) },
                            repsMax: $0.repsMax.map { Int($0) }, weightKg: $0.weightKg, durationS: $0.durationS,
                            distanceM: $0.distanceM)
                    })
            })
    }
}
