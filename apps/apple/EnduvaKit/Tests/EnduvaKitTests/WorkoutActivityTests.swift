import Foundation
import Testing

@testable import EnduvaKit

/// The Live Activity content of a running workout: current exercise and set, completed sets, the rest.
struct WorkoutActivityTests {
    let start = Date(timeIntervalSince1970: 1_800_000_000)
    let bench = UUID()
    let squat = UUID()

    private func exercise(_ id: UUID, done: [Bool]) -> LoggedExercise {
        let sets = done.enumerated().map { index, isDone in
            LoggedSet(
                id: .v7(),
                data: WorkoutSetData(
                    workoutExerciseId: UUID().wire, sortOrder: index, kind: .normal, weightKg: 80, reps: 8,
                    completedAt: isDone ? start : nil))
        }
        return LoggedExercise(
            id: .v7(), data: .init(workoutId: "", exerciseId: id.wire, sortOrder: 0), sets: sets)
    }

    private func workout(_ exercises: [LoggedExercise]) -> LoggedWorkout {
        LoggedWorkout(
            id: .v7(),
            workout: WorkoutData(
                title: "Push", startedAt: start, timeZone: "UTC", source: .ios, recordingMode: .none,
                healthkitSaveOwner: .none),
            exercises: exercises)
    }

    private var names: [UUID: String] { [bench: "Bench Press", squat: "Squat"] }

    @Test func showsTheFirstOpenSetOfTheFirstUnfinishedExercise() {
        let logged = workout([exercise(bench, done: [true, true]), exercise(squat, done: [true, false, false])])
        let content = WorkoutActivityContent(logged, names: names, restEnds: nil, now: start)
        #expect(content.attributes == .init(workoutId: logged.id, title: "Push", startedAt: start))
        #expect(
            content.state == .init(exercise: "Squat", set: 2, setCount: 3, completedSets: 3, restEnds: nil))
    }

    @Test func showsTheLastExerciseWithoutAnOpenSetOnceEverySetIsDone() {
        let content = WorkoutActivityContent(
            workout([exercise(bench, done: [true]), exercise(squat, done: [true])]), names: names, restEnds: nil)
        #expect(content.state.exercise == "Squat" && content.state.set == nil && content.state.completedSets == 2)
    }

    @Test func emptyWorkoutAndUnknownExerciseHaveNoName() {
        let empty = WorkoutActivityContent(workout([]), names: names, restEnds: nil)
        #expect(empty.state == .init(exercise: nil, set: nil, setCount: 0, completedSets: 0, restEnds: nil))
        let unknown = WorkoutActivityContent(workout([exercise(UUID(), done: [false])]), names: names, restEnds: nil)
        #expect(unknown.state.exercise == nil && unknown.state.set == 1)
    }

    @Test func keepsOnlyARestThatHasNotEnded() {
        let logged = workout([exercise(bench, done: [true, false])])
        let now = start.addingTimeInterval(30)
        let running = WorkoutActivityContent(logged, names: names, restEnds: now.addingTimeInterval(60), now: now)
        #expect(running.state.restEnds == now.addingTimeInterval(60))
        let over = WorkoutActivityContent(logged, names: names, restEnds: now.addingTimeInterval(-1), now: now)
        #expect(over.state.restEnds == nil)
    }
}
