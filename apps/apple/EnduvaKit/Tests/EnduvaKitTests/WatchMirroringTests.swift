import Foundation
import Testing

@testable import EnduvaKit

/// The Watch's part of a mirrored workout (task 2.9): it alone saves, whichever device finishes, and it reports
/// `lost` only when no session of its own recorded the workout and no save of its own is in Health.
@MainActor @Suite struct WatchMirroringTests {
    let clock = TestClock()
    let server = FakeSyncServer()
    let phone: WorkoutLogger
    let watch: WorkoutLogger
    let recorder = FakeRecorder()

    init() throws {
        phone = WorkoutLogger(engine: try device(server, clock: clock), now: { [clock] in clock.now })
        watch = WorkoutLogger(engine: try device(server, clock: clock), now: { [clock] in clock.now })
    }

    private func status(_ id: UUID) async throws -> WorkoutData.healthkitStatusPayload? {
        try await watch.workout(id)?.workout.healthkitStatus
    }

    /// The iPhone starts and wakes the Watch, whose session waits for the workout until the iPhone attaches it.
    private func startOnPhone() async throws -> UUID {
        let id = try await phone.start(title: "Push", recording: .mirroredFromPhone)
        recorder.startUnbound()
        try await watch.receiveOnWatch(
            try await phone.outgoingMessage(attach: id), recorder: recorder)
        return id
    }

    /// The phone pushed the create before attaching, so the Watch binds while its store is still missing the row.
    private func bindBeforePull(recording: WorkoutRecording = .mirroredFromPhone) async throws -> UUID {
        let id = try await phone.start(title: "Push", recording: recording)
        try #require(await phone.engine.sync() == .synced)
        recorder.startUnbound()
        try await watch.receiveOnWatch(try await phone.outgoingMessage(attach: id), recorder: recorder)
        try #require(recorder.isRecording && recorder.workoutId == id)
        try #require(try await watch.workout(id) == nil)
        return id
    }

    @Test(arguments: [WorkoutRecording.mirroredFromPhone, .phoneOnly])
    func aBoundSessionStopsWhenThePullShowsItCannotSave(_ recording: WorkoutRecording) async throws {
        let id = try await bindBeforePull(recording: recording)
        if recording == .mirroredFromPhone {
            try await phone.finish(id)
            try await phone.recordHealth(id, RecordedHealth(status: .saved, workoutUUID: .v7()))
            try #require(await phone.engine.sync() == .synced)
        }

        try #require(await watch.engine.sync() == .synced)
        let pulled = try #require(try await watch.workout(id)?.workout)
        try await watch.settleOnWatch(recorder: recorder)

        #expect(recorder.discarded && !recorder.isRecording && recorder.workoutId == nil)
        #expect(recorder.endedAt == nil)
        #expect(try await watch.workout(id)?.workout == pulled)
        #expect(try await watch.engine.pendingCount() == 0)
    }

    @Test func aPulledTombstoneStopsASessionBoundBeforeTheWorkoutArrived() async throws {
        let id = try await bindBeforePull()
        try await phone.discard(id)
        try #require(await phone.engine.sync() == .synced)
        try #require(await watch.engine.sync() == .synced)
        #expect(try await watch.engine.rowState(WorkoutEntity.self, id: id) == .deleted)

        try await watch.settleOnWatch(recorder: recorder)

        #expect(recorder.discarded && !recorder.isRecording && recorder.workoutId == nil)
        #expect(recorder.endedAt == nil)
    }

    @Test func aResyncClearingAWorkoutRowKeepsItsBoundSession() async throws {
        let id = try await bindBeforePull()
        try #require(await watch.engine.sync() == .synced)
        try #require(try await watch.engine.rowState(WorkoutEntity.self, id: id) == .live)
        try await phone.discard(id)
        try #require(await phone.engine.sync() == .synced)
        // The purge expires the Watch's cursor before it has seen a tombstone. The snapshot clears its cache row.
        await server.purge()
        try #require(await watch.engine.sync() == .synced)
        #expect(try await watch.engine.rowState(WorkoutEntity.self, id: id) == .absent)

        try await watch.settleOnWatch(recorder: recorder)

        #expect(recorder.isRecording && recorder.workoutId == id)
        #expect(!recorder.discarded && recorder.endedAt == nil)
    }

    @Test func aSessionTheIPhoneStartedRecordsItsWorkoutAndSavesWhenTheIPhoneFinishes() async throws {
        let id = try await startOnPhone()
        #expect(recorder.workoutId == id && recorder.isRecording)
        #expect(try await watch.activeWorkout()?.id == id)

        // Finished on the iPhone; the queued finish arrives later: the session ends at the iPhone's end time.
        clock.advance(days: 1.0 / 24)
        try await phone.finish(id)
        try await watch.receiveOnWatch(try await phone.outgoingMessage(), recorder: recorder)
        let finished = try #require(try await watch.workout(id)?.workout)
        #expect(recorder.endedAt == finished.endedAt && finished.endedAt == clock.now)
        #expect(
            finished.healthkitStatus == .saved && finished.healthkitWorkoutUuid == recorder.outcome.workoutUUID?.wire)
        // The same finish again (the other channel) saves nothing more.
        recorder.outcome = RecordedHealth(status: .saved, workoutUUID: .v7())
        try await watch.receiveOnWatch(try await phone.outgoingMessage(), recorder: recorder)
        #expect(try await watch.workout(id)?.workout.healthkitWorkoutUuid == finished.healthkitWorkoutUuid)
    }

    @Test func aFinishFromTheSyncPullSavesToo() async throws {
        let id = try await startOnPhone()
        try await phone.finish(id)
        #expect(await phone.engine.sync() == .synced)
        #expect(await watch.engine.sync() == .synced)
        try await watch.settleOnWatch(recorder: recorder)
        #expect(try await status(id) == .saved && recorder.endedAt != nil)
    }

    @Test func anAttachAfterThePhonesFinishBindsAndSavesOnceAtItsEndTime() async throws {
        // The Watch is collecting for the iPhone's start, but the attach comes after the iPhone already finished.
        let id = try await phone.start(title: "Push", recording: .mirroredFromPhone)
        recorder.startUnbound()
        clock.advance(days: 1.0 / 24)
        try await phone.finish(id)
        let endedAt = clock.now
        try await watch.receiveOnWatch(try await phone.outgoingMessage(attach: id), recorder: recorder)
        #expect(!recorder.discarded && recorder.endedAt == endedAt)
        #expect(try await status(id) == .saved)
        // The same message again saves nothing more.
        recorder.outcome = RecordedHealth(status: .saved, workoutUUID: .v7())
        try await watch.receiveOnWatch(try await phone.outgoingMessage(attach: id), recorder: recorder)
        #expect(try await watch.workout(id)?.workout.healthkitWorkoutUuid != recorder.outcome.workoutUUID?.wire)
    }

    @Test func anAttachForAWorkoutNoLongerTheWatchsDropsTheSession() async throws {
        let id = try await phone.start(title: "Push", recording: .mirroredFromPhone)
        try await phone.finish(id)
        try await phone.recordHealth(id, RecordedHealth(status: .lost))
        recorder.startUnbound()
        try await watch.receiveOnWatch(try await phone.outgoingMessage(attach: id), recorder: recorder)
        #expect(recorder.discarded && recorder.endedAt == nil)
        #expect(try await status(id) == .lost)
    }

    @Test func aMessageQueuedForAnotherAccountChangesNothing() async throws {
        // Queued under the old account (e.g. a finish via transferUserInfo), delivered after a relink: the session the
        // iPhone started for the new account keeps waiting for its own workout.
        let other = WorkoutLogger(
            engine: try SyncEngine(
                container: SyncEngine.inMemoryContainer(), account: .v7(), transport: server,
                now: { [clock] in clock.now }),
            now: { [clock] in clock.now })
        let id = try await other.start(title: "Push", recording: .mirroredFromPhone)
        try await other.finish(id)
        recorder.startUnbound()
        try await watch.receiveOnWatch(try await other.outgoingMessage(attach: id), recorder: recorder)
        #expect(try await watch.workout(id) == nil)
        #expect(recorder.isRecording && recorder.workoutId == nil && !recorder.discarded)
        #expect(try await watch.engine.pendingCount() == 0)
    }

    @Test func anAttachAfterTheSessionEndedChangesNothing() async throws {
        let id = try await phone.start(title: "Push", recording: .mirroredFromPhone)
        recorder.startUnbound()
        let generation = SessionGeneration()
        let ticket = generation.ticket
        generation.advance()
        try await watch.receiveOnWatch(try await phone.outgoingMessage(attach: id), recorder: recorder, ticket: ticket)
        #expect(recorder.workoutId == nil && !recorder.discarded)
    }

    @Test func aMessageSuspendedAcrossAWipeLeavesTheNextRecordingAlone() async throws {
        // Admitted under one session, suspended (here in the settle's wait for recovery) while the Watch is wiped and
        // a new recording starts: the old message must not discard or end the new session.
        _ = try await phone.start(title: "Push", recording: .mirroredFromPhone)
        let generation = SessionGeneration()
        let ticket = generation.ticket
        recorder.recoveryPending = true
        let delivery = Task {
            try await watch.receiveOnWatch(try await phone.outgoingMessage(), recorder: recorder, ticket: ticket)
        }
        await recorder.untilRecoveryAwaited()
        generation.advance()
        let next = UUID.v7()
        recorder.finishRecovery(restoring: next)
        try await delivery.value
        #expect(recorder.isRecording && recorder.workoutId == next)
        #expect(!recorder.discarded && recorder.endedAt == nil)
    }

    @Test func aFinishQueuedDuringRecoveryWaitsForTheRecoveredSession() async throws {
        // A crash relaunch: the session survives but isn't back yet when the queued finish is delivered.
        let id = try await watch.startOnWatch(
            title: "Legs", routine: nil, recording: .mirroredFromWatch, recorder: recorder)
        recorder.discard()
        recorder.recoveryPending = true
        try await watch.finish(id)
        let finish = Task { try await watch.settleOnWatch(recorder: recorder) }
        await recorder.untilRecoveryAwaited()
        #expect(try await status(id) == .recording)
        recorder.finishRecovery(restoring: id)
        try await finish.value
        #expect(try await status(id) == .saved && recorder.endedAt != nil)
    }

    @Test func aQueuedFinishThatIsTheFirstAttachBindsASessionRecoveredUnbound() async throws {
        // The Watch crashed while recording for the iPhone, before the first attach. On relaunch the queued finish
        // (which carries the attach) arrives while the session is still being recovered: it binds and saves.
        let id = try await phone.start(title: "Push", recording: .mirroredFromPhone)
        clock.advance(days: 1.0 / 24)
        try await phone.finish(id)
        recorder.recoveryPending = true
        let message = try await phone.outgoingMessage(attach: id)
        let delivery = Task { try await watch.receiveOnWatch(message, recorder: recorder) }
        await recorder.untilRecoveryAwaited()
        recorder.finishRecoveryUnbound()
        try await delivery.value
        #expect(!recorder.discarded && recorder.endedAt == clock.now && recorder.recorded(id))
        #expect(try await status(id) == .saved)
    }

    @Test func theWatchMirrorsOnlyWhileTheSessionOfItsTicketIsCurrent() async throws {
        let id = try await watch.startOnWatch(
            title: "Legs", routine: nil, recording: .mirroredFromWatch, recorder: recorder)
        let generation = SessionGeneration()
        let ticket = generation.ticket
        await watch.mirrorOnWatch(recorder: recorder, ticket: ticket)
        #expect(recorder.sent.count == 1 && recorder.sent.last?.changes.contains { $0.entityId == id } == true)
        // The session ended (a wipe; maybe a relink with the next account's recording): nothing crosses any more.
        generation.advance()
        await watch.mirrorOnWatch(recorder: recorder, ticket: ticket)
        #expect(recorder.sent.count == 1)
    }

    @Test func aFinishAfterThePhonePushedTheCreateBindsTheSessionAndSavesOnceTheWatchPulls() async throws {
        // The iPhone's sync pushed the create before Finish, and the Watch never got the first attach: the finish's
        // message carries no create, and the Watch can't reach the API yet.
        let id = try await phone.start(title: "Push", recording: .mirroredFromPhone)
        #expect(await phone.engine.sync() == .synced)
        recorder.startUnbound()
        clock.advance(days: 1.0 / 24)
        let message = try await phone.finish(id, message: id)
        try await watch.receiveOnWatch(message, recorder: recorder)
        #expect(!recorder.discarded && recorder.isRecording && recorder.workoutId == id && recorder.recorded(id))
        #expect(try await watch.workout(id) == nil)
        // Once the Watch syncs, the finish arrives and the session ends at it and saves.
        #expect(await phone.engine.sync() == .synced)
        #expect(await watch.engine.sync() == .synced)
        try await watch.settleOnWatch(recorder: recorder)
        let finished = try #require(try await watch.workout(id)?.workout)
        #expect(recorder.endedAt == finished.endedAt && finished.endedAt == clock.now)
        #expect(finished.healthkitStatus == .saved)
    }

    @Test func powerLossReportsLostOnlyOnceFinishedAndOnlyWithoutAnOwnSave() async throws {
        let id = try await watch.startOnWatch(
            title: "Legs", routine: nil, recording: .mirroredFromWatch, recorder: recorder)
        #expect(recorder.mirrored)
        // The Watch powers off: no session survives the relaunch. Nothing is reported while the workout goes on.
        recorder.discard()
        try await watch.settleOnWatch(recorder: recorder)
        #expect(try await status(id) == .recording)
        // Finished (here or on the iPhone): no save of its own is in Health, so lost.
        try await watch.finishOnWatch(id, recorder: recorder)
        #expect(try await status(id) == .lost && recorder.endedAt == nil)
    }

    @Test func aSaveThatWentThroughBeforeARelaunchIsReportedSaved() async throws {
        let id = try await watch.startOnWatch(title: "Legs", routine: nil, recorder: recorder)
        recorder.discard()
        let saved = UUID.v7()
        recorder.saved[id] = saved
        try await watch.finishOnWatch(id, recorder: recorder)
        let workout = try #require(try await watch.workout(id)?.workout)
        #expect(workout.healthkitStatus == .saved && workout.healthkitWorkoutUuid == saved.wire)
    }

    @Test func anUnreadableHealthStoreLeavesTheOutcomeUnknownUntilItCanBeRead() async throws {
        let id = try await watch.startOnWatch(title: "Legs", routine: nil, recorder: recorder)
        // The save failed or went through; Health can't be read to tell: nothing is reported.
        recorder.healthUnreadable = true
        try await watch.finishOnWatch(id, recorder: recorder)
        #expect(try await status(id) == .recording)
        // A relaunch while still unreadable: still nothing, never `lost`.
        try await watch.settleOnWatch(recorder: recorder)
        #expect(try await status(id) == .recording)
        // Readable again, the original save shows up: saved.
        let saved = UUID.v7()
        (recorder.healthUnreadable, recorder.saved[id]) = (false, saved)
        try await watch.settleOnWatch(recorder: recorder)
        let workout = try #require(try await watch.workout(id)?.workout)
        #expect(workout.healthkitStatus == .saved && workout.healthkitWorkoutUuid == saved.wire)
    }
}

extension WatchMirroringTests {
    @Test func onlyTheWatchThatRecordedAWorkoutReportsItLost() async throws {
        // A Watch-only workout recorded elsewhere (another Watch of the account) and finished: this Watch's sync pulls
        // it, but it has no session of its own, so it stays pending rather than `lost`.
        let id = try await phone.start(title: "Legs", recording: .watchOnly)
        try await phone.finish(id)
        try await watch.adopt(try await phone.outgoingMessage())
        try await watch.settleOnWatch(recorder: recorder)
        #expect(try await status(id) == .recording)
    }

    @Test func aFinishOnTheWatchReachesTheIPhoneBeforeTheSessionEnds() async throws {
        let id = try await watch.startOnWatch(
            title: "Legs", routine: nil, recording: .mirroredFromWatch, recorder: recorder)
        try await watch.finishOnWatch(id, recorder: recorder)
        let last = try #require(recorder.sent.last)
        #expect(recorder.sentWhileRecording.last == true)
        // The iPhone adopts the whole workout, finish included.
        try await phone.adopt(last)
        #expect(try await phone.workout(id)?.workout.endedAt != nil)
        #expect(try await phone.workout(id)?.workout.recordingMode == .mirrored)
    }

    @Test func aWorkoutDiscardedOnTheIPhoneEndsTheSessionWithoutSaving() async throws {
        let id = try await startOnPhone()
        try await phone.discard(id)
        try await watch.receiveOnWatch(try await phone.outgoingMessage(), recorder: recorder)
        #expect(recorder.discarded && recorder.endedAt == nil)
        #expect(try await watch.workout(id) == nil)
    }

    @Test func neverSavesAWorkoutItIsNotTheAuthorityFor() async throws {
        let id = try await phone.start(title: "Push", recording: .phoneOnly)
        try await phone.finish(id)
        try await watch.receiveOnWatch(try await phone.outgoingMessage(), recorder: recorder)
        #expect(try await status(id) == .recording && recorder.endedAt == nil)
    }
}
