import Foundation
import Testing

@testable import EnduvaKit

/// An exercise's per-workout bests and records, by the rules of `@enduva/domain` (task 2.10).
@Suite struct ExerciseProgressTests {
    let bench = UUID.v7()
    let squat = UUID.v7()
    let day = Date(timeIntervalSince1970: 1_793_000_000)

    private func workout(_ days: Double, _ sets: [(UUID, WorkoutSetKind, Double?, Int?, Bool)]) -> LoggedWorkout {
        let id = UUID.v7()
        let start = day.addingTimeInterval(days * 86_400)
        let exercises = Dictionary(grouping: sets.enumerated(), by: { $0.element.0 }).map { exerciseId, sets in
            LoggedExercise(
                id: .v7(), data: WorkoutExerciseData(workoutId: id.wire, exerciseId: exerciseId.wire, sortOrder: 0),
                sets: sets.map { index, set in
                    LoggedSet(
                        id: .v7(),
                        data: WorkoutSetData(
                            workoutExerciseId: "", sortOrder: index, kind: set.1, weightKg: set.2, reps: set.3,
                            completedAt: set.4 ? start.addingTimeInterval(Double(index) * 60) : nil))
                })
        }
        return LoggedWorkout(
            id: id,
            workout: WorkoutData(
                title: "W", startedAt: start, timeZone: "UTC", source: .ios, recordingMode: .none,
                healthkitSaveOwner: .none),
            exercises: exercises)
    }

    @Test func estimatesOneRepMaxWithEpleyWithinOneToTwelveReps() {
        #expect(ExerciseProgress.estimateOneRepMax(weightKg: 100, reps: 1) == 100)
        #expect(abs(ExerciseProgress.estimateOneRepMax(weightKg: 100, reps: 10)! - 133.33) < 0.01)
        #expect(ExerciseProgress.estimateOneRepMax(weightKg: 100, reps: 13) == nil)
        #expect(ExerciseProgress.estimateOneRepMax(weightKg: 0, reps: 5) == nil)
    }

    @Test func givesPerWorkoutBestsOldestFirstAndRecordsWithTheirWorkout() throws {
        let newer = workout(7, [(bench, .normal, 100, 5, true), (bench, .normal, 90, 8, true)])
        let older = workout(
            0,
            [
                (bench, .warmup, 40, 10, true), (bench, .normal, 95, 5, true), (bench, .normal, 60, 15, true),
                (bench, .normal, 120, 1, false), (squat, .normal, 200, 1, true),
            ])
        let progress = ExerciseProgress(exerciseId: bench, history: [newer, older])

        #expect(progress.sessions.map(\.id) == [older.id, newer.id])
        let first = try #require(progress.sessions.first)
        #expect(first.maxWeightKg == 95 && first.volumeKg == 1375 && first.maxReps == 15)
        #expect(abs(first.estOneRepMaxKg! - 95 * (1 + 5.0 / 30)) < 1e-9)
        #expect(progress.records.map(\.kind) == [.maxWeight, .estOneRepMax, .maxVolumeSet, .maxReps])
        #expect(progress.records.map(\.workoutId) == [newer.id, newer.id, older.id, older.id])
        #expect(progress.records.map(\.value).first == 100)
    }

    @Test func keepsBodyweightSessionsAndLeavesOutOthers() {
        let bodyweight = workout(0, [(bench, .normal, nil, 12, true)])
        let warmupOnly = workout(1, [(bench, .warmup, 40, 10, true)])
        let progress = ExerciseProgress(exerciseId: bench, history: [bodyweight, warmupOnly])
        #expect(progress.sessions.map(\.id) == [bodyweight.id])
        #expect(progress.sessions.first?.estOneRepMaxKg == nil && progress.sessions.first?.volumeKg == 0)
        #expect(progress.records.map(\.kind) == [.maxReps])
        #expect(ExerciseProgress(exerciseId: squat, history: []).sessions.isEmpty)
    }
}
