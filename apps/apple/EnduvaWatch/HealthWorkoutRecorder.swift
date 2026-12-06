import EnduvaKit
import Foundation
import HealthKit
import Observation

/// The Watch's `HKWorkoutSession` for a strength workout: a traditional strength training session with a live builder
/// that collects heart rate and energy (task 2.8b), mirrored to the iPhone when it runs there too (task 2.9). The Watch
/// is the recorder and the only device that saves this workout to Health (02-architecture, recording modes
/// `watch_only` and `mirrored`); the `HKWorkout` carries the Enduva workout id, the recorder and this session's id,
/// so the iPhone's import skips it and the reconciliation can tell the Watch's own save apart from an iPhone fallback.
@MainActor @Observable
final class HealthWorkoutRecorder: NSObject, WorkoutSessionRecorder {
    /// The latest heart rate in beats per minute; nil until the first sample.
    private(set) var heartRate: Double?
    private(set) var isRecording = false
    /// Messages from the mirroring iPhone (its set changes, a finish, the workout of a session it started).
    @ObservationIgnored var onReceive: (MirroredWorkoutMessage) -> Void = { _ in }

    @ObservationIgnored private let store = HKHealthStore()
    @ObservationIgnored private var session: HKWorkoutSession?
    @ObservationIgnored private var builder: HKLiveWorkoutBuilder?
    @ObservationIgnored private var recording: (workoutId: UUID?, session: UUID)?
    @ObservationIgnored private let ending = SingleFlight<RecordedHealth?>()
    /// The one recovery of this launch, which every caller awaits (the recovery callback, the activation, every settle).
    @ObservationIgnored private var recovery: Task<Void, Never>?
    @ObservationIgnored private let defaults: UserDefaults
    /// The Enduva sessions (the store's), so a recovery that resumes after a wipe installs nothing.
    @ObservationIgnored private let generation: SessionGeneration

    /// The Enduva workouts this Watch's sessions recorded, newest last, so only this Watch reports one lost.
    static let recordedKey = "enduva.watch.recordedWorkouts"

    init(generation: SessionGeneration, defaults: UserDefaults = .standard) {
        self.generation = generation
        self.defaults = defaults
    }

    var workoutId: UUID? { recording?.workoutId }

    struct Unavailable: Error {}
    struct SessionEnded: Error {}

    private static var configuration: HKWorkoutConfiguration {
        let configuration = HKWorkoutConfiguration()
        configuration.activityType = .traditionalStrengthTraining
        configuration.locationType = .indoor
        return configuration
    }

    func start(workoutId: UUID, at date: Date, mirrored: Bool, ticket: SessionTicket) async throws {
        try await begin(Self.configuration, workoutId: workoutId, at: date, mirrored: mirrored, ticket: ticket)
    }

    /// The iPhone started a workout and woke this app (`startWatchApp`): the session starts now and records the
    /// Enduva workout the iPhone attaches over the data channel.
    func startForPhone(_ configuration: HKWorkoutConfiguration, ticket: SessionTicket) async {
        guard !isRecording else { return }
        try? await begin(configuration, workoutId: nil, at: Date(), mirrored: true, ticket: ticket)
    }

    private func begin(
        _ configuration: HKWorkoutConfiguration, workoutId: UUID?, at date: Date, mirrored: Bool,
        ticket: SessionTicket
    ) async throws {
        guard HKHealthStore.isHealthDataAvailable() else { throw Unavailable() }
        try await store.requestAuthorization(
            toShare: [HKObjectType.workoutType()],
            read: [HKQuantityType(.heartRate), HKQuantityType(.activeEnergyBurned)])
        // Created only while the session the start was requested in is current, never for the next one.
        guard
            let session = try ticket.ifCurrent({
                try HKWorkoutSession(healthStore: store, configuration: configuration)
            })
        else { throw SessionEnded() }
        let builder = session.associatedWorkoutBuilder()
        builder.dataSource = HKLiveWorkoutDataSource(healthStore: store, workoutConfiguration: configuration)
        builder.delegate = self
        session.delegate = self
        let sessionId = UUID()
        session.startActivity(with: date)
        do {
            try await builder.beginCollection(at: date)
            if let workoutId {
                try await builder.addMetadata(
                    HealthKitMetadataKeys.watchRecording(workoutId: workoutId, session: sessionId))
            }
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
        if let workoutId { remember(workoutId) }
        // Best effort: without the iPhone the Watch records on its own.
        if mirrored { try? await session.startMirroringToCompanionDevice() }
    }

    func attach(workoutId: UUID) async throws {
        guard let builder, let recording, recording.workoutId == nil else { return }
        try await builder.addMetadata(
            HealthKitMetadataKeys.watchRecording(workoutId: workoutId, session: recording.session))
        // Ended (a wipe, a discard) or replaced while the tags were written: not this session's to bind any more.
        guard self.recording?.session == recording.session else { return }
        self.recording = (workoutId, recording.session)
        remember(workoutId)
    }

    func recorded(_ workoutId: UUID) -> Bool {
        (defaults.stringArray(forKey: Self.recordedKey) ?? []).contains(workoutId.uuidString)
    }

    /// Forgets the recordings of an Enduva session that ended (the wipe).
    func forgetRecordings() { defaults.removeObject(forKey: Self.recordedKey) }

    private func remember(_ workoutId: UUID) {
        let ids = (defaults.stringArray(forKey: Self.recordedKey) ?? []).filter { $0 != workoutId.uuidString }
        defaults.set(Array((ids + [workoutId.uuidString]).suffix(20)), forKey: Self.recordedKey)
    }

    /// Takes back a session that outlived the app (a crash or relaunch while it ran), once per launch, from the
    /// recovery callback or the activation, whichever comes first; both wait for it, so no settle reports the workout
    /// lost meanwhile. `recoverActiveWorkoutSession` can fail, e.g. after power loss, and then the workout's settle
    /// reports the recording lost.
    func recover() async {
        let ticket = generation.ticket
        if recovery == nil { recovery = Task { await self.restore(ticket: ticket) } }
        await recovery?.value
    }

    private func restore(ticket: SessionTicket) async {
        guard !isRecording, let session = try? await store.recoverActiveWorkoutSession() else { return }
        // A recording started meanwhile owns the recorder; a wipe meanwhile ends what was recovered unsaved.
        guard !isRecording else { return }
        guard ticket.isCurrent else {
            session.end()
            session.associatedWorkoutBuilder().discardWorkout()
            return
        }
        let builder = session.associatedWorkoutBuilder()
        builder.dataSource = HKLiveWorkoutDataSource(
            healthStore: store, workoutConfiguration: session.workoutConfiguration)
        builder.delegate = self
        session.delegate = self
        let tags = builder.metadata
        let workoutId = (tags[HealthKitMetadataKeys.enduvaWorkoutId] as? String).flatMap(UUID.init(uuidString:))
        let sessionId = (tags[HealthKitMetadataKeys.enduvaSessionId] as? String).flatMap(UUID.init(uuidString:))
        (self.session, self.builder) = (session, builder)
        recording = (workoutId, sessionId ?? UUID())
        isRecording = true
    }

    /// Single-flight: a second finish while the first is saving gets the same outcome instead of ending the builder
    /// again.
    func end(at date: Date) async -> RecordedHealth? {
        await ending.run { await self.finish(at: date) }
    }

    private func finish(at date: Date) async -> RecordedHealth? {
        guard let session, let builder, let recording, let workoutId = recording.workoutId else {
            return RecordedHealth(status: .lost)
        }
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
        // Health that can't be read leaves it unknown: the settle asks again (`ownSave`).
        if saved == nil {
            guard let found = try? await saves(of: workoutId) else { return nil }
            saved =
                HealthReconciliation.existingSave(of: workoutId, by: .watch, session: recording.session, in: found)?
                .uuid
        }
        return summary(of: builder, status: saved == nil ? .lost : .saved, workout: saved)
    }

    func discard() {
        // A finish in progress saves what it ends; a discard can't take its builder away.
        guard !ending.isRunning else { return }
        session?.end()
        builder?.discardWorkout()
        reset()
    }

    func ownSave(of workoutId: UUID) async throws -> UUID? {
        try await saves(of: workoutId).first { $0.isVerified && $0.recorder == .watch }?.uuid
    }

    func send(_ message: MirroredWorkoutMessage) async {
        guard let session, let data = try? message.encoded() else { return }
        try? await session.sendToRemoteWorkoutSession(data: data)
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

    /// The Health workouts tagged with the Enduva workout `workoutId` that this app may read, with the Enduva app that
    /// saved each.
    private func saves(of workoutId: UUID) async throws -> [TaggedHealthWorkout] {
        let tag = HealthKitMetadataKeys.watchRecording(workoutId: workoutId, session: UUID())
        let predicate = HKQuery.predicateForObjects(
            withMetadataKey: HealthKitMetadataKeys.enduvaWorkoutId,
            allowedValues: [tag[HealthKitMetadataKeys.enduvaWorkoutId] ?? ""])
        let query = HKSampleQueryDescriptor(predicates: [.workout(predicate)], sortDescriptors: [])
        let found = try await query.result(for: store)
        return found.compactMap {
            TaggedHealthWorkout(
                uuid: $0.uuid, metadata: $0.metadata ?? [:],
                source: HealthSaveSource(
                    bundleIdentifier: $0.sourceRevision.source.bundleIdentifier, app: Bundle.main.bundleIdentifier ?? ""
                ),
                startDate: $0.startDate)
        }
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

extension HealthWorkoutRecorder: HKWorkoutSessionDelegate {
    nonisolated func workoutSession(
        _ workoutSession: HKWorkoutSession, didChangeTo toState: HKWorkoutSessionState,
        from fromState: HKWorkoutSessionState, date: Date
    ) {}

    nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: any Error) {}

    /// Decoded off the main actor, so only Sendable values cross.
    nonisolated func workoutSession(
        _ workoutSession: HKWorkoutSession, didReceiveDataFromRemoteWorkoutSession data: [Data]
    ) {
        let messages = data.compactMap { try? MirroredWorkoutMessage($0) }
        let sender = ObjectIdentifier(workoutSession)
        // Only the running session's data: a late batch of an ended one (e.g. before a wipe) is dropped.
        Task { @MainActor in
            guard self.session.map(ObjectIdentifier.init) == sender else { return }
            messages.forEach(self.onReceive)
        }
    }

    /// The iPhone went away: logging goes on here; the next change or sync hands it what it missed.
    nonisolated func workoutSession(
        _ workoutSession: HKWorkoutSession, didDisconnectFromRemoteDeviceWithError error: (any Error)?
    ) {}
}
