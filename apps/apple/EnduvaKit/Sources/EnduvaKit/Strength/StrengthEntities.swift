import EnduvaAPIClient
import Foundation

public typealias RoutineFolderData = Components.Schemas.RoutineFolderData
public typealias RoutineData = Components.Schemas.RoutineData
public typealias RoutineExercise = Components.Schemas.RoutineData.exercisesPayloadPayload
public typealias RoutineTargetSet = Components.Schemas.RoutineData.exercisesPayloadPayload.setsPayloadPayload
public typealias WorkoutData = Components.Schemas.WorkoutData
public typealias WorkoutExerciseData = Components.Schemas.WorkoutExerciseData
public typealias WorkoutSetData = Components.Schemas.WorkoutSetData
public typealias WorkoutSetKind = Components.Schemas.WorkoutSetKind

// The synced strength entities (ADR-0004, 03-domain-model). Workouts, their exercises and their sets are separate
// rows, so the Watch and the iPhone can log the same workout; a child refers to its parent by id, and its create is
// queued after the parent's, so the outbox pushes the parent first.

/// A folder of routines. Not health data.
public enum RoutineFolderEntity: SyncEntity {
    public typealias Payload = RoutineFolderData
    public static let key = "routine_folder"
}

/// A routine: a template of exercises with target sets. Not health data.
public enum RoutineEntity: SyncEntity {
    public typealias Payload = RoutineData
    public static let key = "routine"
}

/// A logged strength workout. Health data.
public enum WorkoutEntity: SyncEntity {
    public typealias Payload = WorkoutData
    public static let key = "workout"
}

/// One exercise of a workout. Health data.
public enum WorkoutExerciseEntity: SyncEntity {
    public typealias Payload = WorkoutExerciseData
    public static let key = "workout_exercise"
}

/// One set of a workout exercise. Health data.
public enum WorkoutSetEntity: SyncEntity {
    public typealias Payload = WorkoutSetData
    public static let key = "workout_set"
}

extension String {
    /// Whether this payload id refers to `id`, whatever its case.
    func refers(to id: UUID) -> Bool { UUID(uuidString: self) == id }
}
