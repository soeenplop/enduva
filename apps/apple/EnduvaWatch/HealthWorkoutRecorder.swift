import EnduvaKit
import Foundation
import HealthKit
import Observation

/// The Watch's `HKWorkoutSession` for a Watch-only strength workout (task 2.8b): a traditional strength training
/// session with a live builder that collects heart rate and energy. The Watch is the recorder and the only device
/// that saves this workout to Health (02-architecture, recording mode `watch_only`); the `HKWorkout` carries the Enduva
/// workout id, the recorder and this session's id, so the iPhone's import skips it and task 2.9's reconciliation can
/// tell the Watch's own save apart from an iPhone fallback.
@MainActor @Observable
final class HealthWorkoutRecorder: NSObject, WorkoutSessionRecorder {
    /// The latest heart rate in beats per minute; nil until the first sample.
    private(set) var heartRate: Double?
    private(set) var isRecording = false

    @ObservationIgnored private let store = HKHealthStore()
    @ObservationIgnored private var session: HKWorkoutSession?
    @ObservationIgnored private var builder: HKLiveWorkoutBuilder?
    @ObservationIgnored private var recording: (workoutId: UUID, session: UUID)?
    @ObservationIgnored private let ending = SingleFlight<RecordedHealth>()
    /// The store's session generation: a start still waiting for HealthKit when the session ends is dropped.
    @ObservationIgnored private let generation: SessionGeneration

    struct Unavailable: Error {}
    struct SessionEnded: Error {}

    init(generation: SessionGeneration) {
        self.generation = generation
        super.init()
    }

    func start(workoutId: UUID, at date: Date) async throws {
        let ticket = generation.ticket
        guard HKHealthStore.isHealthDataAvailable() else { throw Unavailable() }
        try await store.requestAuthorization(
            toShare: [HKObjectType.workoutType()],
            read: [HKQuantityType(.heartRate), HKQuantityType(.activeEnergyBurned)])
        guard ticket.isCurrent else { throw SessionEnded() }
        let configuration = HKWorkoutConfiguration()
        configuration.activityType = .traditionalStrengthTraining
        configuration.locationType = .indoor
        let session = try HKWorkoutSession(healthStore: store, configuration: configuration)
        let builder = session.associatedWorkoutBuilder()
        builder.dataSource = HKLiveWorkoutDataSource(healthStore: store, workoutConfiguration: configuration)
        builder.delegate = self
        let sessionId = UUID()
        session.startActivity(with: date)
        do {
            try await builder.beginCollection(at: date)
            try await builder.addMetadata(
                HealthKitMetadataKeys.watchRecording(workoutId: workoutId, session: sessionId))
            guard ticket.isCurrent else { throw SessionEnded() }
        } catch {
            // The caller reports the recording lost: nothing of this session may keep running or be saved.
            session.end()
            builder.discardWorkout()
            throw error
        }
        self.session = session
        self.builder = builder
        recording = (workoutId, sessionId)
        isRecording = true
    }

    /// Single-flight: a second finish while the first is saving gets the same outcome instead of ending the builder
    /// again.
    func end(at date: Date) async -> RecordedHealth {
        await ending.run { await self.finish(at: date) }
    }

    private func finish(at date: Date) async -> RecordedHealth {
        guard let session, let builder, let recording else { return RecordedHealth(status: .lost) }
        defer { reset() }
        session.stopActivity(with: date)
        var saved: UUID?
        do {
            try await builder.endCollection(at: date)
            saved = try await builder.finishWorkout()?.uuid
        } catch {}
        session.end()
        // The save may have gone through before an error: only this session's own save counts, and only a workout
        // that can be found by its UUID is `saved`.
        if saved == nil { saved = await savedWorkout(recording.workoutId, session: recording.session) }
        return summary(of: builder, status: saved == nil ? .lost : .saved, workout: saved)
    }

    func discard() {
        // A finish in progress saves what it ends; a discard can't take its builder away.
        guard !ending.isRunning else { return }
        session?.end()
        builder?.discardWorkout()
        reset()
    }

    private func summary(
        of builder: HKLiveWorkoutBuilder, status: WorkoutData.healthkitStatusPayload, workout: UUID?
    ) -> RecordedHealth {
        let bpm = HKUnit.count().unitDivided(by: .minute())
        let heart = builder.statistics(for: HKQuantityType(.heartRate))
        return RecordedHealth(
            status: status, workoutUUID: workout,
            avgHeartRate: heart?.averageQuantity()?.doubleValue(for: bpm),
            maxHeartRate: heart?.maximumQuantity()?.doubleValue(for: bpm),
            energyKcal: builder.statistics(for: HKQuantityType(.activeEnergyBurned))?.sumQuantity()?
                .doubleValue(for: .kilocalorie()))
    }

    /// This app's saved workout of the Enduva workout `workoutId` from the session `session`, if there is one.
    private func savedWorkout(_ workoutId: UUID, session: UUID) async -> UUID? {
        let tags = HealthKitMetadataKeys.watchRecording(workoutId: workoutId, session: session)
        let predicate = HKQuery.predicateForObjects(
            withMetadataKey: HealthKitMetadataKeys.enduvaWorkoutId,
            allowedValues: [tags[HealthKitMetadataKeys.enduvaWorkoutId] ?? ""])
        let query = HKSampleQueryDescriptor(predicates: [.workout(predicate)], sortDescriptors: [])
        let found = (try? await query.result(for: store)) ?? []
        let sessionTag = tags[HealthKitMetadataKeys.enduvaSessionId]
        return found.first {
            $0.metadata?[HealthKitMetadataKeys.enduvaSessionId] as? String == sessionTag
                && $0.sourceRevision.source == HKSource.default()
        }?.uuid
    }

    private func reset() {
        session = nil
        builder = nil
        recording = nil
        isRecording = false
        heartRate = nil
    }
}

extension HealthWorkoutRecorder: HKLiveWorkoutBuilderDelegate {
    nonisolated func workoutBuilderDidCollectEvent(_ workoutBuilder: HKLiveWorkoutBuilder) {}

    nonisolated func workoutBuilder(
        _ workoutBuilder: HKLiveWorkoutBuilder, didCollectDataOf collectedTypes: Set<HKSampleType>
    ) {
        let type = HKQuantityType(.heartRate)
        guard collectedTypes.contains(type) else { return }
        let latest = workoutBuilder.statistics(for: type)?.mostRecentQuantity()?
            .doubleValue(for: HKUnit.count().unitDivided(by: .minute()))
        Task { @MainActor in if self.isRecording { self.heartRate = latest } }
    }
}
