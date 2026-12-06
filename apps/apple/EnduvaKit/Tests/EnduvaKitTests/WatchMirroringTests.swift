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
            .attach(workoutId: id, changes: try await phone.outgoingChanges()), recorder: recorder)
        return id
    }

    @Test func aSessionTheIPhoneStartedRecordsItsWorkoutAndSavesWhenTheIPhoneFinishes() async throws {
        let id = try await startOnPhone()
        #expect(recorder.workoutId == id && recorder.isRecording)
        #expect(try await watch.activeWorkout()?.id == id)

        // Finished on the iPhone; the queued finish arrives later: the session ends at the iPhone's end time.
        clock.advance(days: 1.0 / 24)
        try await phone.finish(id)
        try await watch.receiveOnWatch(.changes(try await phone.outgoingChanges()), recorder: recorder)
        let finished = try #require(try await watch.workout(id)?.workout)
        #expect(recorder.endedAt == finished.endedAt && finished.endedAt == clock.now)
        #expect(
            finished.healthkitStatus == .saved && finished.healthkitWorkoutUuid == recorder.outcome.workoutUUID?.wire)
        // The same finish again (the other channel) saves nothing more.
        recorder.outcome = RecordedHealth(status: .saved, workoutUUID: .v7())
        try await watch.receiveOnWatch(.changes(try await phone.outgoingChanges()), recorder: recorder)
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

    @Test func anAttachForAWorkoutThatNoLongerRecordsDropsTheSession() async throws {
        let id = try await phone.start(title: "Push", recording: .mirroredFromPhone)
        try await phone.finish(id)
        recorder.startUnbound()
        try await watch.receiveOnWatch(
            .attach(workoutId: id, changes: try await phone.outgoingChanges()), recorder: recorder)
        #expect(recorder.discarded && recorder.endedAt == nil)
        // No session of its own recorded it: the iPhone may save it.
        #expect(try await status(id) == .lost)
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

    @Test func aFinishOnTheWatchReachesTheIPhoneBeforeTheSessionEnds() async throws {
        let id = try await watch.startOnWatch(
            title: "Legs", routine: nil, recording: .mirroredFromWatch, recorder: recorder)
        try await watch.finishOnWatch(id, recorder: recorder)
        let last = try #require(recorder.sent.last)
        #expect(recorder.sentWhileRecording.last == true)
        // The iPhone adopts the whole workout, finish included.
        try await phone.adopt(last.changes)
        #expect(try await phone.workout(id)?.workout.endedAt != nil)
        #expect(try await phone.workout(id)?.workout.recordingMode == .mirrored)
    }

    @Test func aWorkoutDiscardedOnTheIPhoneEndsTheSessionWithoutSaving() async throws {
        let id = try await startOnPhone()
        try await phone.discard(id)
        try await watch.receiveOnWatch(.changes(try await phone.outgoingChanges()), recorder: recorder)
        #expect(recorder.discarded && recorder.endedAt == nil)
        #expect(try await watch.workout(id) == nil)
    }

    @Test func neverSavesAWorkoutItIsNotTheAuthorityFor() async throws {
        let id = try await phone.start(title: "Push", recording: .phoneOnly)
        try await phone.finish(id)
        try await watch.receiveOnWatch(.changes(try await phone.outgoingChanges()), recorder: recorder)
        #expect(try await status(id) == .recording && recorder.endedAt == nil)
    }
}
