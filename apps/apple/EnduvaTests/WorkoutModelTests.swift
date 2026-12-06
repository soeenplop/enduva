import EnduvaKit
import Foundation
import Testing

@testable import Enduva

/// A sync server that is never reachable: everything stays in the outbox.
private struct Unreachable: SyncTransport {
    func push(_: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult] { throw .unavailable }
    func pull(cursor _: String?, limit _: Int) async throws(SyncTransportError) -> SyncChanges { throw .unavailable }
    func snapshot(page _: String?) async throws(SyncTransportError) -> SyncSnapshotPage { throw .unavailable }
}

private struct NoExercises: ExerciseSearching {
    func search(_: String) async throws -> [ExerciseInfo] { [] }
}

/// What the model handed to the Live Activity, latest last.
@MainActor private final class LiveActivityLog {
    var shown: [WorkoutActivityContent?] = []
}

/// The Watch as the model sees it; `onWake` runs while the wake is in flight (e.g. the Watch's session connecting).
@MainActor private final class FakeMirror: WorkoutMirrorBase {
    var isWatchAvailable = true
    /// Moves on with a sign-out (`PhoneWorkoutMirror.reset`).
    var generation = 0
    var onWake: () async -> Void = {}
    private(set) var sent: [MirroredWorkoutMessage] = []
    private(set) var queued: [MirroredWorkoutMessage] = []
    var queuedAtSync: [Int] = []

    func wakeWatch() async -> Bool {
        await onWake()
        return true
    }

    func send(_ message: MirroredWorkoutMessage) async { sent.append(message) }
    func queue(_ message: MirroredWorkoutMessage) { queued.append(message) }
}

/// `WorkoutModel` saves typed weight and reps before actions that read the sets, and keeps the Live Activity current.
@MainActor struct WorkoutModelTests {
    let model: WorkoutModel
    private let live = LiveActivityLog()

    init() throws {
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: UUID(), transport: Unreachable())
        model = WorkoutModel(
            logger: WorkoutLogger(engine: engine), catalog: ExerciseCatalog(remote: NoExercises(), file: nil),
            sync: {}, liveActivity: { [live] in live.shown.append($0) })
    }

    private func typeIntoFirstSet() async throws -> LoggedExercise {
        await model.start(nil, title: "Push")
        await model.add(ExerciseInfo(id: .v7(), name: "Bench Press"))
        let exercise = try #require(model.active?.exercises.first)
        model.draft(try #require(exercise.sets.first), weightKg: 80, reps: 8)
        return exercise
    }

    @Test func addSetCopiesTheTypedValuesNotStaleOnes() async throws {
        let exercise = try await typeIntoFirstSet()
        await model.addSet(to: exercise)
        let sets = try #require(model.active?.exercises.first?.sets)
        #expect(sets.map(\.data.weightKg) == [80, 80] && sets.map(\.data.reps) == [8, 8])
    }

    @Test func typingBackTheStoredValuesDropsTheDraft() async throws {
        let exercise = try await typeIntoFirstSet()
        await model.saveDrafts()
        let set = try #require(model.active?.exercises.first?.sets.first)
        model.draft(set, weightKg: 85, reps: 8)
        model.draft(set, weightKg: 80, reps: 8)
        await model.addSet(to: exercise)
        let sets = try #require(model.active?.exercises.first?.sets)
        #expect(sets.map(\.data.weightKg) == [80, 80])
    }

    @Test func addSetWaitsForADraftSaveAlreadyRunning() async throws {
        let exercise = try await typeIntoFirstSet()
        // Focus loss starts a save; Add set comes while its write is still in flight.
        let focusLoss = Task { await model.saveDrafts() }
        await Task.yield()
        await model.addSet(to: exercise)
        await focusLoss.value
        let sets = try #require(model.active?.exercises.first?.sets)
        #expect(sets.map(\.data.weightKg) == [80, 80] && sets.map(\.data.reps) == [8, 8])
    }

    @Test func finishKeepsTheTypedValues() async throws {
        _ = try await typeIntoFirstSet()
        let finished = try #require(await model.finish())
        #expect(finished.sets.map(\.data.weightKg) == [80] && finished.sets.map(\.data.reps) == [8])
    }

    @Test func liveActivityFollowsSetsAndRestAndEndsOnDiscard() async throws {
        let exercise = try await typeIntoFirstSet()
        #expect(live.shown.last??.state.set == 1)
        let set = try #require(exercise.sets.first)
        var data = set.data
        data.completedAt = .now
        await model.save(set, data, in: exercise)
        let state = try #require(live.shown.last??.state)
        #expect(state.completedSets == 1 && state.set == nil && state.restEnds != nil)
        model.skipRest()
        #expect(live.shown.last??.state.restEnds == nil)
        await model.discard()
        #expect(live.shown.last == .some(nil))
    }

    @Test func liveActivityEndsOnFinish() async throws {
        _ = try await typeIntoFirstSet()
        _ = await model.finish()
        #expect(live.shown.last == .some(nil))
    }

    @Test func liveActivityDropsChangesOfAnInvalidatedSession() async throws {
        let gate = LiveActivityGate(show: { [live] in live.shown.append($0) })
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: UUID(), transport: Unreachable())
        let old = WorkoutModel(
            logger: WorkoutLogger(engine: engine), catalog: ExerciseCatalog(remote: NoExercises(), file: nil),
            sync: {}, liveActivity: gate.bind())
        old.startRest(60)
        #expect(live.shown.count == 1)
        gate.invalidate()
        #expect(live.shown.last == .some(nil))
        // A refresh of the old session that finishes after sign-out or an account switch changes nothing.
        old.startRest(90)
        await old.load()
        old.skipRest()
        #expect(live.shown.count == 2)
        gate.bind()(nil)
        #expect(live.shown.count == 3)
    }

    // MARK: Mirrored workouts

    private func mirrored(sync: @escaping @MainActor () async -> Void = {}) throws -> (WorkoutModel, FakeMirror) {
        let mirror = FakeMirror()
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: UUID(), transport: Unreachable())
        let model = WorkoutModel(
            logger: WorkoutLogger(engine: engine), catalog: ExerciseCatalog(remote: NoExercises(), file: nil),
            sync: sync, mirror: mirror)
        return (model, mirror)
    }

    @Test func aWatchConnectingBeforeTheWorkoutExistsStillGetsItsAttach() async throws {
        let (model, mirror) = try mirrored()
        // The Watch's session connects while the wake is still in flight: no workout to hand over yet.
        mirror.onWake = {
            await model.load()
            await model.mirrorActive()
        }
        await model.start(nil, title: "Push")
        let id = try #require(model.active?.id)
        // The start itself attaches the new workout, with no further edit.
        #expect(mirror.sent.last?.attachedWorkout == id)
        #expect(mirror.sent.last?.changes.contains { $0.entityId == id } == true)
    }

    @Test func theFinishIsQueuedForTheWatchBeforeTheSyncCanPushIt() async throws {
        // What the mirror had queued whenever a sync (which can push and so drain the outbox) started.
        let mirror = FakeMirror()
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: UUID(), transport: Unreachable())
        let model = WorkoutModel(
            logger: WorkoutLogger(engine: engine), catalog: ExerciseCatalog(remote: NoExercises(), file: nil),
            sync: { [mirror] in mirror.queuedAtSync.append(mirror.queued.count) }, mirror: mirror)
        await model.start(nil, title: "Push")
        let id = try #require(model.active?.id)
        for _ in 0..<20 { await Task.yield() }
        let before = mirror.queuedAtSync.count
        _ = await model.finish()
        for _ in 0..<20 where mirror.queuedAtSync.count == before { await Task.yield() }
        // The first sync after the finish found it queued, with the workout's create and its finish.
        #expect(mirror.queuedAtSync.dropFirst(before).first == 1)
        #expect(mirror.queued.last?.changes.filter { $0.entityId == id }.count == 2)
        // It attaches the workout too: a Watch whose first attach never arrived still binds its session.
        #expect(mirror.queued.last?.attachedWorkout == id)
    }

    @Test func workSuspendedAcrossASignOutHandsTheWatchNothing() async throws {
        let base = FakeMirror()
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: UUID(), transport: Unreachable())
        let model = WorkoutModel(
            logger: WorkoutLogger(engine: engine), catalog: ExerciseCatalog(remote: NoExercises(), file: nil),
            sync: {}, mirror: BoundWorkoutMirror(base: base))
        await model.start(nil, title: "Push")
        let sent = base.sent.count
        // Signed out (the shared mirror moves on) while this account's model still sends and finishes.
        base.generation += 1
        await model.mirrorActive()
        _ = await model.finish()
        #expect(base.sent.count == sent && base.queued.isEmpty)
        // A wake that resumes after a sign-out doesn't count either.
        let bound = BoundWorkoutMirror(base: base)
        base.onWake = { base.generation += 1 }
        #expect(await bound.wakeWatch() == false && !bound.isWatchAvailable)
    }
}
