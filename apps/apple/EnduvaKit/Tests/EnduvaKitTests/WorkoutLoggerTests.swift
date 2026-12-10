import Foundation
import Testing

@testable import EnduvaKit

/// Strength logging on the sync store: offline first, parents before children, previous values and the summary.
@Suite struct WorkoutLoggerTests {
    let clock = TestClock()
    let server = FakeSyncServer()
    let engine: SyncEngine
    let logger: WorkoutLogger
    let squat = UUID.v7()
    let bench = UUID.v7()

    init() throws {
        engine = try device(server, clock: clock)
        logger = WorkoutLogger(
            engine: engine, now: { [clock] in clock.now }, timeZone: { TimeZone(identifier: "Europe/Berlin")! })
    }

    private func routine() -> SyncItem<RoutineData> {
        let target = RoutineTargetSet(kind: .warmup, reps: 10, weightKg: 40)
        let work = RoutineTargetSet(kind: .normal, reps: 5, weightKg: 100, rpe: 8)
        return SyncItem(
            id: .v7(), version: 1,
            payload: RoutineData(
                name: "Legs",
                exercises: [.init(exerciseId: squat.wire, restS: 120, sets: [target, work])]),
            pending: false)
    }

    @Test func startsFromARoutineWithItsTargetSetsNotDone() async throws {
        let routine = routine()
        let id = try await logger.start(title: "Legs", routine: routine)
        let workout = try #require(try await logger.workout(id))

        #expect(workout.workout.routineId == routine.id.wire && workout.workout.timeZone == "Europe/Berlin")
        #expect(
            workout.workout.source == .ios && workout.workout.recordingMode == WorkoutData.recordingModePayload.none)
        #expect(workout.exercises.map(\.exerciseId) == [squat])
        let sets = try #require(workout.exercises.first?.sets.map(\.data))
        #expect(sets.map(\.kind) == [.warmup, .normal] && sets.map(\.weightKg) == [40, 100])
        #expect(sets.allSatisfy { $0.completedAt == nil } && sets[1].rpe == 8)
        // Parents are queued before their children, so the push sends them first.
        let order = try await engine.queuedMutations().map(\.entity)
        #expect(order == [WorkoutEntity.key, WorkoutExerciseEntity.key, WorkoutSetEntity.key, WorkoutSetEntity.key])
        #expect(try await logger.activeWorkout()?.id == id)
    }

    @Test func logsOfflineAndSyncsOnReconnect() async throws {
        await server.setOffline(true)
        let id = try await logger.start(title: "Push")
        let exercise = try await logger.addExercise(bench, to: id)
        let set = try #require(try await logger.workout(id)?.exercises.first?.sets.first)
        var values = set.data
        values.weightKg = 80
        values.reps = 8
        values.rir = 2
        try await logger.updateSet(set.id, values)
        try await logger.setCompleted(set.id, true)
        try await logger.addSet(to: exercise)
        try await logger.finish(id)
        #expect(await engine.sync() == .offline)
        #expect(try await engine.pendingCount() > 0)

        await server.setOffline(false)
        #expect(await engine.sync() == .synced)
        #expect(try await engine.pendingCount() == 0)

        // Another device of the account pulls the whole workout.
        let phone = try device(server)
        #expect(await phone.sync() == .synced)
        let pulled = try #require(try await WorkoutLogger(engine: phone).workout(id))
        #expect(pulled.isFinished && pulled.exercises.count == 1)
        let sets = try #require(pulled.exercises.first?.sets)
        #expect(sets.map(\.data.weightKg) == [80, 80] && sets.map(\.isCompleted) == [true, false])
        #expect(sets[0].data.rir == 2)
    }

    @Test func showsThePreviousWorkoutsSetsAndSummarizes() async throws {
        let first = try await logger.start(title: "A")
        let exercise = try await logger.addExercise(bench, to: first)
        try await logger.addSet(to: exercise)
        for set in try #require(try await logger.workout(first)?.sets) {
            var data = set.data
            (data.weightKg, data.reps) = (60, 10)
            try await logger.updateSet(set.id, data)
            try await logger.setCompleted(set.id, true)
        }
        clock.advance(days: 1 / 24)
        try await logger.finish(first)

        let second = try await logger.start(title: "B")
        #expect(try await logger.previousSets(of: bench).map(\.reps) == [10, 10])
        #expect(try await logger.previousSets(of: squat).isEmpty)
        #expect(try await logger.activeWorkout()?.id == second)

        let summary = WorkoutSummary(try #require(try await logger.workout(first)))
        #expect(summary.duration == 3600 && summary.volumeKg == 1200 && summary.completedSets == 2)
        #expect(summary.exercises == 1)
        #expect(try await logger.history().map(\.id) == [first])
    }

    @Test func volumeLeavesOutWarmupsAndSetsNotDone() {
        let done = Date()
        func set(_ kind: WorkoutSetKind, _ weight: Double?, _ reps: Int?, done completed: Date?) -> LoggedSet {
            LoggedSet(
                id: .v7(),
                data: WorkoutSetData(
                    workoutExerciseId: UUID().wire, sortOrder: 0, kind: kind, weightKg: weight, reps: reps,
                    completedAt: completed))
        }
        let sets = [
            set(.warmup, 40, 10, done: done), set(.normal, 100, 5, done: done), set(.drop, 80, 6, done: done),
            set(.failure, nil, 8, done: done), set(.normal, 100, 5, done: nil),
        ]
        let workout = LoggedWorkout(
            id: .v7(),
            workout: WorkoutData(
                title: "W", startedAt: done, endedAt: done.addingTimeInterval(60), timeZone: "UTC", source: .ios,
                recordingMode: .none, healthkitSaveOwner: .none),
            exercises: [LoggedExercise(id: .v7(), data: .init(workoutId: "", exerciseId: "", sortOrder: 0), sets: sets)]
        )
        let summary = WorkoutSummary(workout)
        #expect(summary.volumeKg == 980 && summary.completedSets == 4 && summary.duration == 60)
    }

    @Test func addsAnExerciseAfterTheLastOneEvenAfterARemoval() async throws {
        let id = try await logger.start(title: "Mixed")
        let first = try await logger.addExercise(squat, to: id)
        try await logger.addExercise(bench, to: id)
        try await logger.removeExercise(first)
        try await logger.addExercise(squat, to: id)
        let exercises = try #require(try await logger.workout(id)?.exercises)
        #expect(exercises.map(\.exerciseId) == [bench, squat] && exercises.map(\.data.sortOrder) == [1, 2])
    }

    @Test func rejectsNewExercisesAndSetsWithoutTheirParents() async throws {
        await #expect(throws: SyncStoreError.notFound) {
            try await logger.addExercise(squat, to: UUID())
        }
        await #expect(throws: SyncStoreError.notFound) {
            try await logger.addSet(to: UUID())
        }
        #expect(try await engine.queuedMutations().isEmpty)
    }

    @Test func rejectsSetWritesWhenItsWorkoutIsMissing() async throws {
        // A child can be present locally before the workout arrives in a pull.
        let exercise = try await engine.create(
            WorkoutExerciseEntity.self, .init(workoutId: UUID().wire, exerciseId: squat.wire, sortOrder: 0))
        let data = WorkoutSetData(workoutExerciseId: exercise.wire, sortOrder: 0, kind: .normal, reps: 5)
        let set = try await engine.create(WorkoutSetEntity.self, data)
        let queued = try await engine.queuedMutations().map(\.mutationId)

        await #expect(throws: SyncStoreError.notFound) { try await logger.addSet(to: exercise) }
        await #expect(throws: SyncStoreError.notFound) { try await logger.setCompleted(set, true) }
        var edited = data
        edited.reps = 10
        await #expect(throws: SyncStoreError.notFound) { try await logger.updateSet(set, edited) }

        #expect(try await engine.item(WorkoutSetEntity.self, id: set)?.payload.reps == 5)
        #expect(try await engine.item(WorkoutSetEntity.self, id: set)?.payload.completedAt == nil)
        #expect(try await engine.queuedMutations().map(\.mutationId) == queued)
    }

    @Test func discardDeletesTheWorkoutWithItsChildren() async throws {
        let id = try await logger.start(title: "Legs", routine: routine())
        try await logger.discard(id)
        #expect(try await logger.workout(id) == nil)
        #expect(try await engine.items(WorkoutExerciseEntity.self).isEmpty)
        #expect(try await engine.items(WorkoutSetEntity.self).isEmpty)
        #expect(try await logger.activeWorkout() == nil)
    }

    @Test func activeWorkoutIgnoresUnfinishedWebUploads() async throws {
        _ = try await engine.create(
            WorkoutEntity.self,
            WorkoutData(
                title: "Web Upload", startedAt: clock.now, endedAt: nil, timeZone: "Europe/Berlin", source: .web,
                recordingMode: .none, healthkitSaveOwner: .none))
        #expect(try await logger.activeWorkout() == nil)
        #expect(try await logger.history().isEmpty)

        let iosId = try await logger.start(title: "iOS Session")
        clock.advance(days: 1 / 24)
        _ = try await engine.create(
            WorkoutEntity.self,
            WorkoutData(
                title: "Newer Web Upload", startedAt: clock.now, endedAt: nil, timeZone: "Europe/Berlin",
                source: .web, recordingMode: .none, healthkitSaveOwner: .none))
        #expect(try await logger.activeWorkout()?.id == iosId)
    }

    @Test func treatsWorkoutWritesAsHealthDataButNotRoutines() {
        func mutation(_ entity: String, _ op: SyncOp = .upsert) -> SyncMutation {
            SyncMutation(
                mutationId: UUID(), entity: entity, entityId: UUID(), op: op, baseVersion: nil, payload: nil,
                clientTime: Date())
        }
        for key in [WorkoutEntity.key, WorkoutExerciseEntity.key, WorkoutSetEntity.key] {
            #expect(HealthDataSendGate.carriesHealthData([mutation(key)]))
            #expect(!HealthDataSendGate.carriesHealthData([mutation(key, .delete)]))
        }
        #expect(
            !HealthDataSendGate.carriesHealthData([mutation(RoutineEntity.key), mutation(RoutineFolderEntity.key)]))
    }
}
