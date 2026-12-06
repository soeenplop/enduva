import Foundation
import Testing

@testable import EnduvaKit

/// Apple Health as the iPhone sees it: the workouts saved there, by whom, and HealthKit's own-source delete rule.
@MainActor
final class FakePhoneHealth: PhoneHealthSaving {
    var workouts: [TaggedHealthWorkout] = []
    var refuses = false
    /// Set: Health can't be read, so nothing is looked up or saved.
    var unreadable = false
    /// Runs while a save is in flight, e.g. a Watch report or an edit arriving meanwhile.
    var duringSave: (() async throws -> Void)?
    private(set) var saves = 0
    /// Set: the next save waits between its lookup and its write until `release()`.
    var holds = false
    private(set) var held: CheckedContinuation<Void, Never>?

    func untilHeld() async { while held == nil { await Task.yield() } }

    func release() {
        holds = false
        held?.resume()
        held = nil
    }
    private(set) var reconciled: Set<UUID> = []

    func save(workoutId: UUID, from start: Date, to end: Date, as recorder: HealthRecorder) async -> PhoneHealthSave {
        if refuses { return .refused }
        if unreadable { return .unknown }
        try? await duringSave?()
        if let existing = HealthReconciliation.existingSave(of: workoutId, by: recorder, in: workouts) {
            return .saved(existing.uuid)
        }
        // Between HealthKit's lookup and its write.
        if holds {
            holds = false
            await withCheckedContinuation { held = $0 }
        }
        saves += 1
        let saved = TaggedHealthWorkout(
            uuid: .v7(), workoutId: workoutId, recorder: recorder, session: .v7(), source: .iphoneApp,
            startDate: start)
        workouts.append(saved)
        return .saved(saved.uuid)
    }

    func reconcile(workoutIds: Set<UUID>) async -> [HealthReconciliation.Plan] {
        reconciled = workoutIds
        let plans = HealthReconciliation.plans(for: workouts.filter { workoutIds.contains($0.workoutId) })
        let deleted = Set(plans.flatMap(\.delete))
        workouts.removeAll { deleted.contains($0.uuid) }
        return plans
    }

    /// The Watch's save, synced into the iPhone's Health: not this app's to delete.
    @discardableResult
    func watchSaved(_ workoutId: UUID, at start: Date, uuid: UUID = .v7()) -> UUID {
        workouts.append(
            TaggedHealthWorkout(
                uuid: uuid, workoutId: workoutId, recorder: .watch, session: .v7(), source: .watchApp,
                startDate: start))
        return uuid
    }
}

/// The iPhone's saves: phone-only once, a fallback only after `lost` or the user's explicit choice, and exactly one
/// `HKWorkout` per Enduva workout after reconciliation.
@MainActor @Suite struct PhoneHealthSaveTests {
    let clock = TestClock()
    let phone: WorkoutLogger
    let health = FakePhoneHealth()

    init() throws {
        phone = WorkoutLogger(engine: try device(FakeSyncServer(), clock: clock), now: { [clock] in clock.now })
    }

    private func workout(_ id: UUID) async throws -> WorkoutData {
        try #require(try await phone.workout(id)?.workout)
    }

    private func finished(_ recording: WorkoutRecording) async throws -> UUID {
        let id = try await phone.start(title: "Push", recording: recording)
        try await phone.finish(id)
        return id
    }

    /// The Watch's report arriving through the sync.
    private func watchReports(_ id: UUID, _ status: WorkoutData.healthkitStatusPayload, uuid: UUID? = nil) async throws
    {
        try await phone.recordHealth(id, RecordedHealth(status: status, workoutUUID: uuid))
    }

    @Test func phoneOnlySavesOnceEvenWhenRetried() async throws {
        let id = try await finished(.phoneOnly)
        try await phone.settleOnPhone(health: health)
        try await phone.settleOnPhone(health: health)
        let saved = try await workout(id)
        #expect(saved.healthkitStatus == .saved && health.workouts.count == 1 && health.saves == 1)
        #expect(saved.healthkitWorkoutUuid == health.workouts.first?.uuid.wire)
        // A retried save after one that went through (its outcome wasn't stored) finds the first.
        try await watchReports(id, .recording)
        try await phone.settleOnPhone(health: health)
        #expect(health.workouts.count == 1 && health.saves == 1)
        #expect(try await workout(id).healthkitStatus == .saved)
    }

    @Test func phoneOnlyRefusedByHealthIsLost() async throws {
        health.refuses = true
        let id = try await finished(.phoneOnly)
        try await phone.settleOnPhone(health: health)
        #expect(try await workout(id).healthkitStatus == .lost && health.workouts.isEmpty)
    }

    @Test func takesOverOnlyAfterTheWatchReportedLost() async throws {
        let id = try await finished(.mirroredFromPhone)
        // Unknown outcome: nothing is saved, however often it settles.
        try await phone.settleOnPhone(health: health)
        #expect(health.workouts.isEmpty)
        #expect(try await workout(id).healthkitStatus == .recording)
        // Power loss: the Watch reports lost, the iPhone saves in its place.
        try await watchReports(id, .lost)
        try await phone.settleOnPhone(health: health)
        let saved = try await workout(id)
        #expect(saved.healthkitStatus == .saved && saved.healthkitSaveOwner == .iphone)
        #expect(health.workouts.map(\.recorder) == [.iphoneFallback])
    }

    @Test func aLostAcknowledgmentAndAManualFallbackLeaveTheWatchSave() async throws {
        let id = try await finished(.mirroredFromPhone)
        // The Watch saved, but its report never arrived; the user saves from the iPhone after the warning. The Watch
        // stays the authority: the workout only notes the fallback.
        try await phone.saveFromPhone(id, health: health)
        let fallback = try await workout(id)
        #expect(fallback.healthkitSaveOwner == .watch && fallback.healthkitStatus == .recording)
        #expect(fallback.healthkitWorkoutUuid == health.workouts.first?.uuid.wire)
        // Settling again changes nothing while only the fallback is in Health.
        try await phone.settleOnPhone(health: health)
        #expect(try await workout(id) == fallback)
        // Health syncs the Watch's save to the iPhone: the fallback goes, the workout points at the Watch's.
        let watch = health.watchSaved(id, at: try await workout(id).startedAt)
        try await phone.settleOnPhone(health: health)
        #expect(health.workouts.map(\.uuid) == [watch])
        let reconciled = try await workout(id)
        #expect(reconciled.healthkitWorkoutUuid == watch.wire && reconciled.healthkitSaveOwner == .watch)
        #expect(reconciled.healthkitStatus == .saved)
    }

    @Test func theManualFallbackIsOnlyForAnUnknownOutcome() async throws {
        let saved = try await finished(.mirroredFromPhone)
        try await watchReports(saved, .saved, uuid: .v7())
        try await phone.saveFromPhone(saved, health: health)
        let running = try await phone.start(title: "Legs", recording: .mirroredFromPhone)
        try await phone.saveFromPhone(running, health: health)
        #expect(health.workouts.isEmpty)
    }

    @Test func aManualFallbackBeforeTheWatchGetsTheFinishLeavesTheWatchToSave() async throws {
        // Disconnected: the iPhone finishes, the user saves from the iPhone; the Watch then gets the finish.
        let server = FakeSyncServer()
        let (phone, watch) = (
            WorkoutLogger(engine: try device(server, clock: clock), now: { [clock] in clock.now }),
            WorkoutLogger(engine: try device(server, clock: clock), now: { [clock] in clock.now })
        )
        let recorder = FakeRecorder()
        let id = try await phone.start(title: "Push", recording: .mirroredFromPhone)
        recorder.startUnbound()
        try await watch.receiveOnWatch(try await phone.outgoingMessage(attach: id), recorder: recorder)
        try await phone.finish(id)
        try await phone.saveFromPhone(id, health: health)
        try await watch.receiveOnWatch(try await phone.outgoingMessage(), recorder: recorder)
        // The Watch still ended its session and saved its recording, with heart rate.
        let saved = try #require(recorder.outcome.workoutUUID)
        #expect(recorder.endedAt != nil)
        #expect(try await watch.workout(id)?.workout.healthkitWorkoutUuid == saved.wire)
        // Its save reaches the iPhone (report and Health): the fallback goes.
        try await phone.adopt(try await watch.outgoingMessage())
        health.watchSaved(id, at: try #require(try await phone.workout(id)).workout.startedAt, uuid: saved)
        try await phone.settleOnPhone(health: health)
        #expect(health.workouts.map(\.uuid) == [saved])
        let workout = try #require(try await phone.workout(id)?.workout)
        #expect(workout.healthkitWorkoutUuid == saved.wire && workout.healthkitSaveOwner == .watch)
    }

    @Test func anUnreadableHealthStoreIsRetriedNotLostOrSavedTwice() async throws {
        let id = try await finished(.phoneOnly)
        health.unreadable = true
        try await phone.settleOnPhone(health: health)
        #expect(try await workout(id).healthkitStatus == .recording && health.workouts.isEmpty)
        // Readable again: the next settle saves it, once.
        health.unreadable = false
        try await phone.settleOnPhone(health: health)
        try await phone.settleOnPhone(health: health)
        #expect(try await workout(id).healthkitStatus == .saved && health.saves == 1)
    }

    @Test func aWatchReportOrAnEditDuringTheSaveStays() async throws {
        let id = try await finished(.mirroredFromPhone)
        try await watchReports(id, .lost)
        // While the fallback saves, a late Watch report of its own save and an edit of the notes arrive.
        let watch = UUID.v7()
        health.duringSave = { [phone] in
            try await phone.recordHealth(id, RecordedHealth(status: .saved, workoutUUID: watch))
            var edited = try #require(try await phone.workout(id)).workout
            edited.notes = "Felt strong"
            try await phone.engine.update(WorkoutEntity.self, id: id, edited)
        }
        try await phone.settleOnPhone(health: health)
        let workout = try await workout(id)
        #expect(workout.healthkitWorkoutUuid == watch.wire && workout.healthkitSaveOwner == .watch)
        #expect(workout.notes == "Felt strong")
    }

    @Test func onlyAFallbackVisibleNeverRepointsTheWatchsSave() async throws {
        // Without workout read access the iPhone sees its own fallback, not the Watch's save the workout points at.
        let id = try await finished(.mirroredFromPhone)
        try await phone.saveFromPhone(id, health: health)
        let watch = UUID.v7()
        try await watchReports(id, .saved, uuid: watch)
        try await phone.settleOnPhone(health: health)
        let workout = try await workout(id)
        #expect(workout.healthkitWorkoutUuid == watch.wire && workout.healthkitSaveOwner == .watch)
        #expect(health.workouts.count == 1)
    }

    @Test func aManualFallbackAndATakeoverOverlappingSaveOnce() async throws {
        let id = try await finished(.mirroredFromPhone)
        // The user's fallback has looked Health up and found nothing; before it writes, the Watch reports `lost`
        // and the settle's takeover starts.
        health.holds = true
        let manual = Task { [phone, health] in try await phone.saveFromPhone(id, health: health) }
        await health.untilHeld()
        try await watchReports(id, .lost)
        let takeover = Task { [phone, health] in try await phone.settleOnPhone(health: health) }
        for _ in 0..<20 { await Task.yield() }
        health.release()
        try await manual.value
        try await takeover.value
        #expect(health.saves == 1 && health.workouts.count == 1)
        let workout = try await workout(id)
        #expect(workout.healthkitStatus == .saved && workout.healthkitSaveOwner == .iphone)
        #expect(workout.healthkitWorkoutUuid == health.workouts.first?.uuid.wire)
    }

    @Test func reconcilesOnlyTheAccountsOwnWorkouts() async throws {
        let id = try await finished(.phoneOnly)
        try await phone.settleOnPhone(health: health)
        #expect(health.reconciled == [id])
    }

    @Test func nothingToSaveForWorkoutsLoggedWithoutHealth() async throws {
        _ = try await finished(.phone)
        try await phone.settleOnPhone(health: health)
        #expect(health.workouts.isEmpty)
    }
}
