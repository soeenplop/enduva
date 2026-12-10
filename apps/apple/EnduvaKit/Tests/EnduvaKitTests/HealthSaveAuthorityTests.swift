import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

@Suite struct HealthSaveAuthorityTests {
    private let end = Date(timeIntervalSince1970: 1_800_000_000)

    private func workout(
        _ recording: WorkoutRecording, status: WorkoutData.healthkitStatusPayload? = .recording, ended: Bool = true
    ) -> WorkoutData {
        WorkoutData(
            title: "Push", startedAt: end.addingTimeInterval(-3600), endedAt: ended ? end : nil, timeZone: "UTC",
            source: recording.source, recordingMode: recording.mode, healthkitSaveOwner: recording.saveOwner,
            healthkitStatus: status)
    }

    @Test func startsMirroredOnlyWithAWatchOrPhoneAround() {
        #expect(HealthSaveAuthority.phoneStart(watchAvailable: true) == .mirroredFromPhone)
        #expect(HealthSaveAuthority.phoneStart(watchAvailable: true, withoutWatch: true) == .phoneOnly)
        #expect(HealthSaveAuthority.phoneStart(watchAvailable: false) == .phoneOnly)
        #expect(HealthSaveAuthority.watchStart(phoneReachable: true) == .mirroredFromWatch)
        #expect(HealthSaveAuthority.watchStart(phoneReachable: false) == .watchOnly)
        // The Watch is the only save authority whenever it records.
        for recording in [WorkoutRecording.mirroredFromPhone, .mirroredFromWatch, .watchOnly] {
            #expect(recording.saveOwner == .watch)
        }
        #expect(WorkoutRecording.phoneOnly.saveOwner == .iphone)
    }

    @Test func watchSavesWhenTheWorkoutEndsAnywhere() {
        // Finished on the iPhone while the Watch was away: the session ends at the iPhone's end time.
        let mirrored = workout(.mirroredFromPhone)
        #expect(HealthSaveAuthority.watchAction(for: mirrored, recording: true) == .endAndSave(at: end))
        #expect(
            HealthSaveAuthority.watchAction(for: workout(.mirroredFromPhone, ended: false), recording: true) == .none)
    }

    @Test func watchDiscardsItsSessionWhenTheWorkoutWasAlreadySaved() {
        let saved = workout(.mirroredFromPhone, status: .saved)
        #expect(HealthSaveAuthority.watchAction(for: saved, recording: true) == .discard)
    }

    @Test func watchWithoutASessionReportsLostOnlyOnceFinished() {
        // Power loss: no session survived. Lost is reported only for a finished workout still recording.
        #expect(HealthSaveAuthority.watchAction(for: workout(.watchOnly), recording: false) == .reportLost)
        #expect(HealthSaveAuthority.watchAction(for: workout(.watchOnly, ended: false), recording: false) == .none)
        for status in [WorkoutData.healthkitStatusPayload.saved, .lost] {
            #expect(
                HealthSaveAuthority.watchAction(for: workout(.watchOnly, status: status), recording: false) == .none)
        }
        // Not the Watch's to save.
        #expect(HealthSaveAuthority.watchAction(for: workout(.phoneOnly), recording: false) == .none)
    }

    @Test func phoneTakesOverOnlyAfterAnExplicitLost() {
        #expect(
            HealthSaveAuthority.phoneAction(for: workout(.mirroredFromPhone, status: .lost)) == .save(.iphoneFallback))
        #expect(HealthSaveAuthority.phoneAction(for: workout(.watchOnly, status: .lost)) == .save(.iphoneFallback))
        // Unknown outcome: pending, never a takeover, however long it takes.
        #expect(HealthSaveAuthority.phoneAction(for: workout(.mirroredFromPhone)) == .pending)
        #expect(HealthSaveAuthority.phoneAction(for: workout(.mirroredFromPhone, status: .saved)) == .none)
        #expect(HealthSaveAuthority.phoneAction(for: workout(.mirroredFromPhone, ended: false)) == .none)
    }

    @Test func phoneOnlySavesOnceWhenFinished() {
        #expect(HealthSaveAuthority.phoneAction(for: workout(.phoneOnly)) == .save(.iphone))
        #expect(HealthSaveAuthority.phoneAction(for: workout(.phoneOnly, ended: false)) == .none)
        #expect(HealthSaveAuthority.phoneAction(for: workout(.phoneOnly, status: .saved)) == .none)
        // Logged without Health (task 2.6).
        #expect(HealthSaveAuthority.phoneAction(for: workout(.phone, status: nil)) == .none)
    }
}

@Suite struct HealthReconciliationTests {
    private let workoutId = UUID.v7()
    private let start = Date(timeIntervalSince1970: 1_800_000_000)

    /// A save by `source`, by default the Enduva app its recorder marker names.
    private func save(
        _ recorder: HealthRecorder?, from source: HealthSaveSource? = nil, session: UUID? = .v7(),
        offset: TimeInterval = 0
    ) -> TaggedHealthWorkout {
        TaggedHealthWorkout(
            uuid: .v7(), workoutId: workoutId, recorder: recorder, session: session,
            source: source ?? (recorder == .watch ? .watchApp : .iphoneApp), startDate: start.addingTimeInterval(offset)
        )
    }

    @Test func watchSaveWinsOverALostAcknowledgmentFallback() throws {
        // The Watch saved, its report was lost, and the user saved from the iPhone: the fallback goes.
        let watch = save(.watch)
        let fallback = save(.iphoneFallback, offset: -5)
        let plan = try #require(HealthReconciliation.plans(for: [fallback, watch]).first)
        #expect(plan.keep == watch)
        #expect(plan.delete == [fallback.uuid])
    }

    @Test func retriedSaveLeavesTheFirst() throws {
        let first = save(.iphone)
        let retry = save(.iphone, offset: 1)
        let plan = try #require(HealthReconciliation.plans(for: [retry, first]).first)
        #expect(plan.keep == first)
        #expect(plan.delete == [retry.uuid])
    }

    @Test func neverDeletesAWatchRecordingOrAnotherSourcesSave() throws {
        let watch = save(.watch)
        let otherWatch = save(.watch, offset: 10)
        let foreign = save(.iphoneFallback, from: .other, offset: 20)
        let plan = try #require(HealthReconciliation.plans(for: [foreign, otherWatch, watch]).first)
        #expect(plan.keep == watch)
        #expect(plan.delete.isEmpty)
    }

    @Test func aForeignWatchMarkerNeverReplacesTheOnlyEnduvaSave() throws {
        // Another app copied the Enduva id and a `watch` marker: the legitimate fallback stays and stays the keeper.
        let foreign = save(.watch, from: .other, offset: -10)
        let spoofedPhone = save(.watch, from: .iphoneApp, offset: -5)
        let fallback = save(.iphoneFallback)
        let plan = try #require(HealthReconciliation.plans(for: [foreign, spoofedPhone, fallback]).first)
        #expect(plan.keep == fallback)
        #expect(plan.delete.isEmpty)
    }

    @Test func unknownMarkersOfThisAppAreNeitherKeptNorDeleted() throws {
        // A later app version's marker, or a save without a session id: not provably ours to keep or delete.
        let unknown = save(nil, from: .iphoneApp, offset: -10)
        let sessionless = save(.iphoneFallback, session: nil, offset: -5)
        let fallback = save(.iphoneFallback)
        let plan = try #require(HealthReconciliation.plans(for: [unknown, sessionless, fallback]).first)
        #expect(plan.keep == fallback)
        #expect(plan.delete.isEmpty)
        #expect(HealthReconciliation.plans(for: [unknown, sessionless]).isEmpty)
    }

    @Test func singleSaveNeedsNothing() {
        let only = save(.watch)
        #expect(HealthReconciliation.plans(for: [only]) == [.init(workoutId: workoutId, keep: only, delete: [])])
        #expect(HealthReconciliation.plans(for: []).isEmpty)
    }

    @Test func existingSaveCountsOnlyTheSameVerifiedRecorder() {
        let session = UUID.v7()
        let fallback = save(.iphoneFallback)
        let watch = save(.watch, session: session)
        // An iPhone fallback never stops the Watch from saving its recording.
        #expect(HealthReconciliation.existingSave(of: workoutId, by: .watch, session: .v7(), in: [fallback]) == nil)
        #expect(HealthReconciliation.existingSave(of: workoutId, by: .watch, session: .v7(), in: [watch]) == nil)
        #expect(HealthReconciliation.existingSave(of: workoutId, by: .watch, session: session, in: [watch]) == watch)
        #expect(
            HealthReconciliation.existingSave(of: workoutId, by: .iphoneFallback, in: [watch, fallback]) == fallback)
        #expect(HealthReconciliation.existingSave(of: .v7(), by: .iphoneFallback, in: [fallback]) == nil)
        // Another app's copy of the tags never counts as Enduva's save.
        let foreign = save(.iphoneFallback, from: .other)
        #expect(HealthReconciliation.existingSave(of: workoutId, by: .iphoneFallback, in: [foreign]) == nil)
    }

    @Test func classifiesTheSourceByBundleId() {
        let app = "de.enduva.app"
        #expect(HealthSaveSource(bundleIdentifier: app, app: app) == .iphoneApp)
        #expect(HealthSaveSource(bundleIdentifier: "de.enduva.app.watchkitapp", app: app) == .watchApp)
        #expect(HealthSaveSource(bundleIdentifier: app, app: "de.enduva.app.watchkitapp") == .iphoneApp)
        #expect(HealthSaveSource(bundleIdentifier: "com.example.app", app: app) == .other)
        #expect(HealthSaveSource(bundleIdentifier: "de.enduva.app.widgets", app: app) == .other)
    }

    @Test func readsTheTagsFromMetadata() {
        let session = UUID.v7()
        let metadata = HealthKitMetadataKeys.phoneRecording(
            workoutId: workoutId, recorder: .iphoneFallback, session: session)
        let tagged = TaggedHealthWorkout(uuid: .v7(), metadata: metadata, source: .iphoneApp, startDate: start)
        #expect(tagged?.recorder == .iphoneFallback)
        #expect(tagged?.session == session)
        #expect(tagged?.workoutId == workoutId)
        #expect(tagged?.isVerified == true)
        #expect(TaggedHealthWorkout(uuid: .v7(), metadata: [:], source: .iphoneApp, startDate: start) == nil)
        let watch = HealthKitMetadataKeys.watchRecording(workoutId: workoutId, session: session)
        #expect(
            TaggedHealthWorkout(uuid: .v7(), metadata: watch, source: .watchApp, startDate: start)?.recorder == .watch)
    }
}
