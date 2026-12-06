import Foundation
import Testing

@testable import EnduvaKit

/// In the API suite (its stub answers the consent reads): the Watch's logging from a routine to the synced workout.
extension APIClientTests {
    private func routine(_ exercise: UUID) -> RoutineData {
        RoutineData(
            name: "Legs",
            exercises: [
                .init(
                    exerciseId: exercise.wire, restS: 120,
                    sets: [RoutineTargetSet(kind: .normal, reps: 5, weightKg: 100)])
            ])
    }

    @Test func theWatchLogsARoutineWorkoutWithRestAndSyncsItWhenFinished() async throws {
        server.answer = (200, #"{"consents":[]}"#)
        let sync = FakeSyncServer()
        let (store, _) = watchStore(sync: sync)
        let squat = UUID.v7()
        let routineId = try await #require(store.open()).logger.engine.create(RoutineEntity.self, routine(squat))
        let recorder = FakeRecorder()
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let model = WatchWorkoutModel(store: store, recorder: recorder, now: { at })
        await model.load()
        #expect(model.routines.map(\.id) == [routineId])

        await model.start(try #require(model.routines.first))
        let active = try #require(model.active)
        #expect(active.workout.source == .watch && recorder.started?.workoutId == active.id)
        let (exercise, open) = try #require(active.current)
        let set = try #require(exercise.sets[safe: open ?? -1])
        #expect(set.data.weightKg == 100 && set.data.reps == 5)

        await model.complete(set, weightKg: 102.5, reps: 6, in: exercise)
        #expect(model.restEnds == at.addingTimeInterval(120))
        let done = try #require(model.active?.sets.first?.data)
        #expect(done.weightKg == 102.5 && done.reps == 6 && done.completedAt == at)
        #expect(model.active?.current?.openSet == nil)
        model.extendRest(by: -150)
        #expect(model.restEnds == at)
        model.skipRest()
        #expect(model.restEnds == nil)

        server.answer = (
            200,
            #"{"consents":[{"purpose":"health_data","granted":true,"consentVersion":"2026-11-draft","#
                + #""grantedAt":"2026-11-29T10:00:00.000Z","currentVersion":"2026-11-draft"}]}"#
        )
        await model.finish()
        #expect(model.active == nil && model.finished?.id == active.id && model.finished?.isFinished == true)
        #expect(model.finished?.workout.healthkitStatus == .saved)
        #expect(await sync.rows.keys.contains { $0.entity == WorkoutEntity.key && $0.id == active.id })
    }

    @Test func discardingDropsTheSessionWithoutAHealthWorkout() async throws {
        let (store, _) = watchStore(sync: FakeSyncServer())
        let routineId = try await #require(store.open()).logger.engine.create(RoutineEntity.self, routine(.v7()))
        let recorder = FakeRecorder()
        let model = WatchWorkoutModel(store: store, recorder: recorder)
        await model.load()
        await model.start(try #require(model.routines.first { $0.id == routineId }))
        #expect(model.active != nil)
        await model.discard()
        #expect(model.active == nil && recorder.discarded && recorder.endedAt == nil)
    }

    @Test func aSecondTapWhileTheFirstStartsStartsNoSecondWorkout() async throws {
        let (store, _) = watchStore(sync: FakeSyncServer())
        let logger = try #require(store.open()).logger
        let routineId = try await logger.engine.create(RoutineEntity.self, routine(.v7()))
        let recorder = FakeRecorder()
        let model = WatchWorkoutModel(store: store, recorder: recorder)
        await model.load()
        let routine = try #require(model.routines.first { $0.id == routineId })
        async let first: Void = model.start(routine)
        async let second: Void = model.start(routine)
        _ = await (first, second)
        #expect(try await logger.engine.items(WorkoutEntity.self).count == 1)
        #expect(recorder.starts == 1 && model.active != nil && !model.isBusy)

        async let finish: Void = model.finish()
        async let again: Void = model.finish()
        _ = await (finish, again)
        #expect(model.finished?.isFinished == true && model.active == nil)
    }

    @Test func theSessionsEndForgetsItsWorkoutSoARelinkedWatchStartsFresh() async throws {
        let (store, auth) = watchStore(sync: FakeSyncServer())
        let routineId = try await #require(store.open()).logger.engine.create(RoutineEntity.self, routine(.v7()))
        let model = WatchWorkoutModel(store: store, recorder: FakeRecorder())
        auth.onSessionEnded = {
            store.wipe()
            model.reset()
        }
        await model.load()
        await model.start(try #require(model.routines.first { $0.id == routineId }))
        let active = try #require(model.active)
        let (exercise, open) = try #require(active.current)
        await model.complete(try #require(exercise.sets[safe: open ?? -1]), weightKg: 50, reps: 5, in: exercise)
        let ticket = try #require(store.open()).ticket
        #expect(model.restEnds != nil && ticket.isCurrent)

        auth.sessionRejected(auth.sessionId)
        #expect(model.active == nil && model.routines.isEmpty && model.restEnds == nil && model.finished == nil)
        // Work of the ended session that resumes now is dropped.
        #expect(!ticket.isCurrent)
        await model.load()
        #expect(model.active == nil)
    }

    @Test func aFinishInFlightAtTheSessionsEndDoesNotBringItsSummaryBack() async throws {
        let (store, auth) = watchStore(sync: FakeSyncServer())
        let routineId = try await #require(store.open()).logger.engine.create(RoutineEntity.self, routine(.v7()))
        let recorder = FakeRecorder()
        let model = WatchWorkoutModel(store: store, recorder: recorder)
        auth.onSessionEnded = {
            store.wipe()
            model.reset()
        }
        await model.load()
        await model.start(try #require(model.routines.first { $0.id == routineId }))
        let (exercise, open) = try #require(model.active?.current)
        await model.complete(try #require(exercise.sets[safe: open ?? -1]), weightKg: 50, reps: 5, in: exercise)

        recorder.holds = true
        let finish = Task { await model.finish() }
        await recorder.untilHeld()
        auth.sessionRejected(auth.sessionId)
        recorder.release()
        await finish.value
        #expect(model.finished == nil && model.active == nil && model.restEnds == nil && !model.failed)
    }

    @Test func aStartWaitingAtTheSessionsEndStartsNoHealthSessionInTheNext() async throws {
        let (store, auth) = watchStore(sync: FakeSyncServer())
        let routineId = try await #require(store.open()).logger.engine.create(RoutineEntity.self, routine(.v7()))
        let recorder = FakeRecorder()
        let model = WatchWorkoutModel(store: store, recorder: recorder)
        auth.onSessionEnded = {
            store.wipe()
            model.reset()
        }
        await model.load()
        let routine = try #require(model.routines.first { $0.id == routineId })

        recorder.holds = true
        let start = Task { await model.start(routine) }
        await recorder.untilHeld()
        auth.sessionRejected(auth.sessionId)
        recorder.release()
        await start.value
        #expect(recorder.started == nil && !recorder.isRecording)
        #expect(model.active == nil && !model.failed)
    }
}

extension Array {
    fileprivate subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}

@Suite struct LoggedWorkoutRestTests {
    @Test func theRestComesFromTheWorkoutsRoutineOrTheDefault() {
        let squat = UUID.v7()
        let routine = SyncItem(
            id: .v7(), version: 1,
            payload: RoutineData(name: "Legs", exercises: [.init(exerciseId: squat.wire, restS: 150, sets: [])]),
            pending: false)
        let exercise = LoggedExercise(
            id: .v7(), data: WorkoutExerciseData(workoutId: UUID.v7().wire, exerciseId: squat.wire, sortOrder: 0),
            sets: [])
        func workout(routine id: UUID?) -> LoggedWorkout {
            LoggedWorkout(
                id: .v7(),
                workout: WorkoutData(
                    routineId: id?.wire, title: "Legs", startedAt: .now, timeZone: "UTC", source: .watch,
                    recordingMode: .watch_only, healthkitSaveOwner: .watch),
                exercises: [exercise])
        }
        #expect(workout(routine: routine.id).rest(for: exercise, routines: [routine]) == 150)
        #expect(workout(routine: nil).rest(for: exercise, routines: [routine]) == LoggedWorkout.defaultRest)
    }
}
