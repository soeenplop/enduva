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

    struct SessionEnded: Error {}

    private(set) var starts = 0
    /// Set: a start or end waits here until `release()`, as HealthKit's authorization or save can.
    var holds = false
    private(set) var held: CheckedContinuation<Void, Never>?

    func start(workoutId: UUID, at date: Date, ticket: SessionTicket) async throws {
        starts += 1
        if refuses { throw Refused() }
        await hold()
        // Like the HealthKit session: created only while the start's own session is current.
        guard ticket.isCurrent else { throw SessionEnded() }
        started = (workoutId, date)
        isRecording = true
    }

    func end(at date: Date) async -> RecordedHealth {
        await hold()
        endedAt = date
        isRecording = false
        return outcome
    }

    func untilHeld() async { while held == nil { await Task.yield() } }

    func release() {
        held?.resume()
        held = nil
    }

    private func hold() async {
        guard holds else { return }
        await withCheckedContinuation { held = $0 }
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

    @Test func aStartRequestedInASessionThatEndedStartsNoHealthSession() async throws {
        let generation = SessionGeneration()
        let ticket = generation.ticket
        generation.advance()
        let id = try await logger.startOnWatch(title: "Legs", routine: nil, recorder: recorder, ticket: ticket)
        #expect(recorder.started == nil && !recorder.isRecording)
        #expect(try await logger.workout(id)?.workout.healthkitStatus == .lost)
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

@MainActor @Suite struct SingleFlightTests {
    @MainActor final class Probe {
        var runs = 0
        var entered = false
        var release: CheckedContinuation<Void, Never>?
    }

    @Test func aCallerArrivingWhileTheWorkRunsGetsItsResultInsteadOfRunningItAgain() async {
        let flight = SingleFlight<Int>()
        let probe = Probe()
        let first = Task {
            await flight.run {
                probe.runs += 1
                await withCheckedContinuation { probe.release = $0 }
                return probe.runs
            }
        }
        while probe.release == nil { await Task.yield() }
        #expect(flight.isRunning)
        let second = Task {
            probe.entered = true
            return await flight.run {
                probe.runs += 1
                return probe.runs
            }
        }
        while !probe.entered { await Task.yield() }
        probe.release?.resume()
        #expect(await first.value == 1)
        #expect(await second.value == 1)
        #expect(probe.runs == 1 && !flight.isRunning)
        // Once done, the next call runs again.
        let again = await flight.run {
            probe.runs += 1
            return probe.runs
        }
        #expect(again == 2)
    }
}
