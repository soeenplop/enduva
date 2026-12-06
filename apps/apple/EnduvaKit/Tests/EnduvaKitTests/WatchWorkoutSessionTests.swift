import Foundation
import Testing

@testable import EnduvaKit

/// A workout session that records what it was asked to do.
@MainActor
final class FakeRecorder: WorkoutSessionRecorder {
    var isRecording = false
    var refuses = false
    var outcome = RecordedHealth(status: .saved, workoutUUID: .v7(), avgHeartRate: 128, maxHeartRate: 171)
    private(set) var started: (workoutId: UUID, at: Date)?
    private(set) var endedAt: Date?

    struct Refused: Error {}

    func start(workoutId: UUID, at date: Date) async throws {
        if refuses { throw Refused() }
        started = (workoutId, date)
        isRecording = true
    }

    func end(at date: Date) async -> RecordedHealth {
        endedAt = date
        isRecording = false
        return outcome
    }

    private(set) var discarded = false

    func discard() {
        discarded = true
        isRecording = false
    }
}

/// A Watch-only workout with its HealthKit session: the Enduva workout comes first and stays intact.
@MainActor @Suite struct WatchWorkoutSessionTests {
    let clock = TestClock()
    let logger: WorkoutLogger
    let recorder = FakeRecorder()

    init() throws {
        logger = WorkoutLogger(engine: try device(FakeSyncServer(), clock: clock), now: { [clock] in clock.now })
    }

    @Test func startsTheSessionForTheWorkoutAndSavesItsOutcomeOnFinish() async throws {
        let id = try await logger.startOnWatch(title: "Legs", routine: nil, recorder: recorder)
        let started = try #require(try await logger.workout(id)?.workout)
        #expect(recorder.started?.workoutId == id && recorder.started?.at == started.startedAt)
        #expect(started.healthkitStatus == .recording && started.healthkitSaveOwner == .watch)

        clock.advance(days: 1.0 / 24)
        try await logger.finishOnWatch(id, recorder: recorder)
        let finished = try #require(try await logger.workout(id)?.workout)
        #expect(recorder.endedAt == finished.endedAt && finished.endedAt != nil)
        #expect(finished.healthkitStatus == .saved)
        #expect(finished.healthkitWorkoutUuid == recorder.outcome.workoutUUID?.wire)
        #expect(finished.avgHeartRate == 128 && finished.maxHeartRate == 171)
    }

    @Test func aSessionThatDoesNotStartIsReportedLostAndTheWorkoutGoesOn() async throws {
        recorder.refuses = true
        let id = try await logger.startOnWatch(title: "Legs", routine: nil, recorder: recorder)
        #expect(try await logger.workout(id)?.workout.healthkitStatus == .lost)
        #expect(try await logger.activeWorkout()?.id == id)

        try await logger.finishOnWatch(id, recorder: recorder)
        let finished = try #require(try await logger.workout(id)?.workout)
        #expect(recorder.endedAt == nil && finished.endedAt != nil && finished.healthkitStatus == .lost)
    }

    @Test func tagsTheHealthWorkoutWithTheEnduvaWorkoutAndTheWatchsSession() {
        let workout = UUID.v7()
        let session = UUID.v7()
        #expect(
            HealthKitMetadataKeys.watchRecording(workoutId: workout, session: session) == [
                "enduva_workout_id": workout.wire, "enduva_recorder": "watch", "enduva_session_id": session.wire,
            ])
    }
}
