import Foundation

/// One exercise's progress over the finished workouts on this device (task 2.10): per-workout bests for the charts
/// and the all-time records. The rules of `@enduva/domain`'s `strength` helpers: only completed sets that aren't
/// warm-ups count, the estimated 1RM is Epley on sets of 1–12 reps, and on a tie the earliest set keeps the record.
public struct ExerciseProgress: Sendable, Equatable {
    public struct Session: Sendable, Equatable, Identifiable {
        /// The workout's id.
        public let id: UUID
        public let startedAt: Date
        public let estOneRepMaxKg: Double?
        public let maxWeightKg: Double?
        public let volumeKg: Double
        public let maxReps: Int?
    }

    public enum RecordKind: String, Sendable, CaseIterable {
        case maxWeight = "max_weight"
        case estOneRepMax = "est_1rm"
        case maxVolumeSet = "max_volume_set"
        case maxReps = "max_reps"
    }

    public struct Record: Sendable, Equatable, Identifiable {
        public let kind: RecordKind
        /// kg, or reps for `maxReps`.
        public let value: Double
        public let workoutId: UUID
        public let achievedAt: Date
        public var id: RecordKind { kind }
    }

    /// Oldest first; workouts without a completed working set of the exercise are left out.
    public let sessions: [Session]
    /// In `RecordKind` order; kinds without a qualifying set are left out.
    public let records: [Record]

    /// Rep-based estimates get unreliable for high-rep sets.
    public static let maxOneRepMaxReps = 12

    /// Epley `w × (1 + r / 30)`; a single rep is the weight itself; nil outside 1–12 reps or without weight.
    public static func estimateOneRepMax(weightKg: Double, reps: Int) -> Double? {
        guard weightKg > 0, (1...maxOneRepMaxReps).contains(reps) else { return nil }
        return reps == 1 ? weightKg : weightKg * (1 + Double(reps) / 30)
    }

    /// A completed working set with the workout it belongs to.
    private struct WorkingSet {
        let workoutId: UUID
        let set: WorkoutSetData
        let at: Date
    }

    /// Workouts still in progress don't count yet, like on the server.
    public init(exerciseId: UUID, history: [LoggedWorkout]) {
        var sessions: [Session] = []
        var all: [WorkingSet] = []
        for workout in history where workout.isFinished {
            let working = workout.exercises.filter { $0.exerciseId == exerciseId }
                .flatMap(\.sets).map(\.data).filter(WorkoutSummary.isWorkingSet)
                .map { WorkingSet(workoutId: workout.id, set: $0, at: $0.completedAt!) }
            let bests = Self.records(working)
            guard !bests.isEmpty else { continue }
            let best = { (kind: RecordKind) in bests.first { $0.kind == kind }?.value }
            sessions.append(
                Session(
                    id: workout.id, startedAt: workout.workout.startedAt, estOneRepMaxKg: best(.estOneRepMax),
                    maxWeightKg: best(.maxWeight), volumeKg: working.reduce(0) { $0 + WorkoutSummary.volumeKg($1.set) },
                    maxReps: best(.maxReps).map { Int($0) }))
            all += working
        }
        self.sessions = sessions.sorted { $0.startedAt < $1.startedAt }
        records = Self.records(all)
    }

    private static func value(_ kind: RecordKind, _ set: WorkoutSetData) -> Double? {
        let weight = set.weightKg ?? 0
        let reps = set.reps ?? 0
        switch kind {
        case .maxWeight: return weight > 0 && reps > 0 ? weight : nil
        case .estOneRepMax: return estimateOneRepMax(weightKg: weight, reps: reps)
        case .maxVolumeSet:
            let volume = WorkoutSummary.volumeKg(set)
            return volume > 0 ? volume : nil
        case .maxReps: return reps > 0 ? Double(reps) : nil
        }
    }

    /// The best working set per kind; the earliest wins a tie.
    private static func records(_ sets: [WorkingSet]) -> [Record] {
        let ordered = sets.enumerated().sorted { ($0.element.at, $0.offset) < ($1.element.at, $1.offset) }.map(
            \.element)
        return RecordKind.allCases.compactMap { kind in
            var best: Record?
            for working in ordered {
                guard let value = value(kind, working.set), value > (best?.value ?? 0) else { continue }
                best = Record(kind: kind, value: value, workoutId: working.workoutId, achievedAt: working.at)
            }
            return best
        }
    }
}
