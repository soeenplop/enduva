import Foundation
import Testing

@testable import EnduvaKit

/// Apple Health as the iPhone sees it: the workouts saved there, by whom, and HealthKit's own-source delete rule.
@MainActor
final class FakePhoneHealth: PhoneHealthSaving {
    var workouts: [TaggedHealthWorkout] = []
    var refuses = false
    private(set) var saves = 0

    func save(workoutId: UUID, from start: Date, to end: Date, as recorder: HealthRecorder) async -> UUID? {
        if let existing = HealthReconciliation.existingSave(of: workoutId, by: recorder, in: workouts) {
            return existing.uuid
        }
        guard !refuses else { return nil }
        saves += 1
        let saved = TaggedHealthWorkout(
            uuid: .v7(), workoutId: workoutId, recorder: recorder, session: .v7(), source: .iphoneApp,
            startDate: start)
        workouts.append(saved)
        return saved.uuid
    }

    func reconcile() async -> [HealthReconciliation.Plan] {
        let plans = HealthReconciliation.plans(for: workouts)
        let deleted = Set(plans.flatMap(\.delete))
        workouts.removeAll { deleted.contains($0.uuid) }
        return plans
    }

    /// The Watch's save, synced into the iPhone's Health: not this app's to delete.
    func watchSaved(_ workoutId: UUID, at start: Date) -> UUID {
        let saved = TaggedHealthWorkout(
            uuid: .v7(), workoutId: workoutId, recorder: .watch, session: .v7(), source: .watchApp,
            startDate: start)
        workouts.append(saved)
        return saved.uuid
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
        // The Watch saved, but its report never arrived; the user saves from the iPhone after the warning.
        try await phone.saveFromPhone(id, health: health)
        #expect(try await workout(id).healthkitSaveOwner == .iphone)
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

    @Test func nothingToSaveForWorkoutsLoggedWithoutHealth() async throws {
        _ = try await finished(.phone)
        try await phone.settleOnPhone(health: health)
        #expect(health.workouts.isEmpty)
    }
}
