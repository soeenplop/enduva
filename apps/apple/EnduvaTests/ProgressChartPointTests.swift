import EnduvaKit
import Foundation
import Testing

@testable import Enduva

/// Every workout gets its own chart slot, so same-day workouts don't share (and stack at) one position.
struct ProgressChartPointTests {
    @Test func givesSameDayWorkoutsTheirOwnSlots() {
        let bench = UUID.v7()
        let day = Date(timeIntervalSince1970: 1_793_000_000)
        let history = [0.0, 0.25, 7].map { (days: Double) -> LoggedWorkout in
            let start = day.addingTimeInterval(days * 86_400)
            let id = UUID.v7()
            let reps = days == 0.25 ? 10 : 5
            let set = LoggedSet(
                id: .v7(),
                data: WorkoutSetData(
                    workoutExerciseId: "", sortOrder: 0, kind: .normal, weightKg: 100, reps: reps,
                    completedAt: start))
            return LoggedWorkout(
                id: id,
                workout: WorkoutData(
                    title: "W", startedAt: start, endedAt: start.addingTimeInterval(3600), timeZone: "UTC",
                    source: .ios, recordingMode: .none, healthkitSaveOwner: .none),
                exercises: [
                    LoggedExercise(
                        id: .v7(),
                        data: WorkoutExerciseData(
                            workoutId: id.uuidString.lowercased(), exerciseId: bench.uuidString.lowercased(),
                            sortOrder: 0),
                        sets: [set])
                ])
        }
        let sessions = ExerciseProgress(exerciseId: bench, history: history).sessions

        let volume = ProgressChartPoint.series(sessions) { $0.volumeKg }
        #expect(volume.map(\.id) == [0, 1, 2])
        #expect(volume.map(\.kg) == [500, 1000, 500])
        #expect(ProgressChartPoint.series(sessions) { $0.maxReps == 10 ? nil : $0.volumeKg }.map(\.id) == [0, 1])
    }

    @Test func labelsTheFirstMiddleAndLastSlotOnce() {
        #expect(ProgressChartPoint.labelled(count: 0).isEmpty)
        #expect(ProgressChartPoint.labelled(count: 1) == [0])
        #expect(ProgressChartPoint.labelled(count: 2) == [0, 1])
        #expect(ProgressChartPoint.labelled(count: 5) == [0, 2, 4])
    }
}
