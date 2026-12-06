import Foundation
import Testing

@testable import EnduvaKit

/// A mirrored workout's live exchange: each device adopts the other's mutations under their own ids, both push them,
/// and the server keeps every change once, with or without a disconnect in between.
@Suite struct MirroredWorkoutTests {
    let clock = TestClock()
    let server = FakeSyncServer()
    let phone: WorkoutLogger
    let watch: WorkoutLogger

    init() throws {
        phone = WorkoutLogger(engine: try device(server, clock: clock), now: { [clock] in clock.now })
        watch = WorkoutLogger(engine: try device(server, clock: clock), now: { [clock] in clock.now })
    }

    /// Sends `from`'s pending workout changes to `to` through the message's wire form, like the data channel.
    @discardableResult
    private func exchange(_ from: WorkoutLogger, to: WorkoutLogger) async throws -> Set<UUID> {
        let data = try await from.outgoingMessage().encoded()
        return try await to.adopt(try MirroredWorkoutMessage(data))
    }

    private func startOnPhone() async throws -> (workout: UUID, exercise: UUID) {
        let id = try await phone.start(title: "Push", recording: .mirroredFromPhone)
        let exercise = try await phone.addExercise(.v7(), to: id)
        try await exchange(phone, to: watch)
        return (id, exercise)
    }

    private func sets(_ logger: WorkoutLogger, _ id: UUID) async throws -> [WorkoutSetData] {
        try #require(try await logger.workout(id)).exercises.flatMap(\.sets).map(\.data)
    }

    @Test func setsFlowBothWaysAndReachTheServerOnce() async throws {
        let (id, exercise) = try await startOnPhone()
        #expect(try await watch.activeWorkout()?.id == id)
        // The Watch logs a set of the iPhone's exercise, the iPhone adds one.
        let set = try #require(try await watch.workout(id)?.exercises.first?.sets.first)
        var done = set.data
        (done.weightKg, done.reps, done.completedAt) = (80, 8, clock.now)
        try await watch.updateSet(set.id, done)
        try await phone.addSet(to: exercise)
        #expect(try await exchange(watch, to: phone) == [set.id])
        try await exchange(phone, to: watch)
        let (phoneNow, watchNow) = (try await sets(phone, id), try await sets(watch, id))
        #expect(phoneNow == watchNow)

        // Both push everything they hold: the server answers the other device's copies as duplicates.
        #expect(await watch.engine.sync() == .synced)
        #expect(await phone.engine.sync() == .synced)
        #expect(await watch.engine.sync() == .synced)
        #expect(try await phone.engine.notices().isEmpty)
        #expect(try await watch.engine.notices().isEmpty)
        let (phoneSets, watchSets) = (try await sets(phone, id), try await sets(watch, id))
        #expect(phoneSets.count == 2 && phoneSets == watchSets)
        #expect(try await phone.engine.pendingCount() == 0)
        #expect(try await watch.engine.pendingCount() == 0)
        #expect(try await phone.engine.item(WorkoutSetEntity.self, id: set.id)?.version == 2)
    }

    @Test func adoptingAgainOrOutOfOrderChangesNothing() async throws {
        let (id, _) = try await startOnPhone()
        // Already adopted: the same message again is a no-op.
        #expect(try await exchange(phone, to: watch).isEmpty)
        // A change whose base isn't the Watch's head (an update it never saw before) is left to the sync.
        try await phone.finish(id)
        let finish = try #require(try await phone.outgoingChanges().last)
        let gap = SyncMutation(
            mutationId: .v7(), entity: finish.entity, entityId: finish.entityId, op: .upsert,
            baseVersion: (finish.baseVersion ?? 0) + 1, payload: finish.payload, clientTime: clock.now)
        #expect(try await watch.adopt([gap]).isEmpty)
        #expect(try await watch.workout(id)?.workout.endedAt == nil)
        // Other entities never cross.
        let foreign = SyncMutation(
            mutationId: .v7(), entity: RoutineEntity.key, entityId: .v7(), op: .upsert, baseVersion: nil,
            payload: Data("{}".utf8), clientTime: clock.now)
        #expect(try await watch.adopt([foreign]).isEmpty)
    }

    @Test func concurrentEditsOfOneRowAreLeftToTheServersConflict() async throws {
        let (id, _) = try await startOnPhone()
        let set = try #require(try await watch.workout(id)?.exercises.first?.sets.first)
        // Both edit the same set from v1, both reach v2; the Watch then completes it on top of its own v2.
        var reps = set.data
        reps.reps = 12
        try await phone.updateSet(set.id, reps)
        var weight = set.data
        weight.weightKg = 90
        try await watch.updateSet(set.id, weight)
        weight.completedAt = clock.now
        try await watch.updateSet(set.id, weight)
        // Same version numbers, different predecessors: neither Watch change follows the iPhone's head.
        #expect(try await exchange(watch, to: phone).isEmpty)
        #expect(try await sets(phone, id).first?.reps == 12)
        #expect(try await sets(phone, id).first?.completedAt == nil)
        // The sync reports the conflict to the device that pushes second, as without mirroring.
        #expect(await phone.engine.sync() == .synced)
        _ = await watch.engine.sync()
        #expect(try await phone.engine.notices().isEmpty)
        #expect(try await watch.engine.notices().map(\.kind) == [.conflict])
    }

    @Test func finishOnThePhoneWhileTheWatchIsDisconnected() async throws {
        let (id, exercise) = try await startOnPhone()
        // Disconnected: the iPhone finishes (synced to the API), the Watch keeps logging a set.
        try await phone.finish(id)
        #expect(await phone.engine.sync() == .synced)
        let added = try await watch.addSet(to: exercise)
        #expect(try await watch.workout(id)?.workout.endedAt == nil)
        // The Watch's next sync pushes its set and pulls the authoritative end time.
        #expect(await watch.engine.sync() == .synced)
        let workout = try #require(try await watch.workout(id))
        #expect(workout.workout.endedAt == clock.now)
        #expect(workout.sets.map(\.id).contains(added))
        #expect(await phone.engine.sync() == .synced)
        #expect(try await sets(phone, id).count == 2)
        #expect(try await phone.engine.notices().isEmpty)
        #expect(try await watch.engine.notices().isEmpty)
    }

    @Test func aFinishQueuedForTheWatchAppliesOnce() async throws {
        let (id, _) = try await startOnPhone()
        try await phone.finish(id)
        // The queued transferUserInfo and the data channel both deliver it.
        let message = try await phone.outgoingMessage()
        let info = try #require(MirroredWorkoutMessage(userInfo: try message.userInfo()))
        #expect(info == message)
        #expect(try await watch.adopt(info).contains(id))
        #expect(try await watch.adopt(message).isEmpty)
        #expect(try await watch.workout(id)?.workout.endedAt == clock.now)
    }

    @MainActor @Test func aFinishCapturedDuringAPushInFlightStillCarriesTheWorkoutAndItsAttach() async throws {
        // The iPhone starts a mirrored workout; the Watch's session waits, the first attach never reached it.
        let id = try await phone.start(title: "Push", recording: .mirroredFromPhone)
        let recorder = FakeRecorder()
        recorder.startUnbound()
        // A sync is already pushing when the user finishes: it would drain the create and the finish right after.
        await server.holdNextPush()
        let sync = Task { [phone] in await phone.engine.sync() }
        await server.untilPushHeld()
        clock.advance(days: 1.0 / 24)
        let message = try await phone.finish(id, message: id)
        await server.releasePush()
        #expect(await sync.value == .synced)
        #expect(try await phone.engine.pendingCount() == 0)
        // The queued message alone (the Watch has no API access) creates, attaches, ends and saves at the phone's time.
        #expect(message.attachedWorkout == id && message.changes.filter { $0.entityId == id }.count == 2)
        try await watch.receiveOnWatch(message, recorder: recorder)
        let workout = try #require(try await watch.workout(id)?.workout)
        #expect(recorder.endedAt == clock.now && workout.endedAt == clock.now && workout.healthkitStatus == .saved)
    }

    @Test func aMessageOfAnotherAccountIsDropped() async throws {
        // Queued under account A (e.g. a finish via transferUserInfo), delivered after a relink to B.
        let id = try await phone.start(title: "Push", recording: .mirroredFromPhone)
        let other = WorkoutLogger(
            engine: try SyncEngine(
                container: SyncEngine.inMemoryContainer(), account: .v7(), transport: server,
                now: { [clock] in clock.now }),
            now: { [clock] in clock.now })
        let message = try await phone.outgoingMessage()
        #expect(try await other.adopt(MirroredWorkoutMessage(message.encoded())).isEmpty)
        #expect(try await other.workout(id) == nil)
        #expect(try await other.engine.pendingCount() == 0)
        // The same message reaches the account it belongs to.
        #expect(try await watch.adopt(message).contains(id))
    }

    @Test func attachCarriesTheWorkoutAndItsChanges() throws {
        let id = UUID.v7()
        let change = SyncMutation(
            mutationId: .v7(), entity: WorkoutEntity.key, entityId: id, op: .delete, baseVersion: 3, payload: nil,
            clientTime: clock.now)
        let message = MirroredWorkoutMessage(account: account, .attach(workoutId: id, changes: [change]))
        #expect(try MirroredWorkoutMessage(message.encoded()) == message)
        #expect(message.attachedWorkout == id)
        #expect(MirroredWorkoutMessage(userInfo: ["other": Data()]) == nil)
    }
}
