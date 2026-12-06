import EnduvaKit
import Foundation
import HealthKit

/// The iPhone's `HKWorkout` saves (task 2.9): a phone-only workout when it ends, and the fallback in the Watch's place.
/// Each save is tagged with the Enduva workout id, the recorder and a session id, so the import skips it, a retry
/// finds it, and the reconciliation can remove this app's duplicates (02-architecture → exactly-once). Reading
/// workouts is requested with the write access: without it the iPhone sees only its own saves, never the Watch's, so
/// it keeps a fallback rather than delete anything.
@MainActor
final class PhoneHealthSaver: PhoneHealthSaving {
    private let store = HKHealthStore()
    /// Whether the session the saver was made for is still signed in; checked before every HealthKit write or delete.
    private let isActive: @MainActor () -> Bool
    /// How far back the reconciliation looks; a duplicate appears within HealthKit's sync delay, not weeks later.
    private static let window: TimeInterval = 30 * 24 * 60 * 60

    init(isActive: @escaping @MainActor () -> Bool) {
        self.isActive = isActive
    }

    func save(workoutId: UUID, from start: Date, to end: Date, as recorder: HealthRecorder) async -> PhoneHealthSave {
        guard HKHealthStore.isHealthDataAvailable() else { return .refused }
        guard await authorize() else { return .unknown }
        guard store.authorizationStatus(for: HKObjectType.workoutType()) == .sharingAuthorized else { return .refused }
        // A failed lookup can't rule out an earlier save that went through: try again later rather than save twice.
        guard
            let tagged = try? await tagged(
                HKQuery.predicateForObjects(
                    withMetadataKey: HealthKitMetadataKeys.enduvaWorkoutId,
                    allowedValues: [HealthKitMetadataKeys.workoutTag(workoutId)]))
        else { return .unknown }
        if let existing = HealthReconciliation.existingSave(of: workoutId, by: recorder, in: tagged.map(\.tag)) {
            return .saved(existing.uuid)
        }
        guard isActive() else { return .unknown }
        let configuration = HKWorkoutConfiguration()
        configuration.activityType = .traditionalStrengthTraining
        configuration.locationType = .indoor
        let builder = HKWorkoutBuilder(healthStore: store, configuration: configuration, device: .local())
        do {
            try await builder.beginCollection(at: start)
            try await builder.addMetadata(
                HealthKitMetadataKeys.phoneRecording(workoutId: workoutId, recorder: recorder, session: UUID()))
            try await builder.endCollection(at: end)
            guard isActive() else {
                builder.discardWorkout()
                return .unknown
            }
            return try await builder.finishWorkout().map { .saved($0.uuid) } ?? .unknown
        } catch {
            // Possibly written anyway: the next settle's lookup finds it.
            builder.discardWorkout()
            return .unknown
        }
    }

    func reconcile(workoutIds: Set<UUID>) async -> [HealthReconciliation.Plan] {
        guard HKHealthStore.isHealthDataAvailable(), !workoutIds.isEmpty, await authorize() else { return [] }
        let recent = HKQuery.predicateForSamples(withStart: Date().addingTimeInterval(-Self.window), end: nil)
        let enduva = HKQuery.predicateForObjects(withMetadataKey: HealthKitMetadataKeys.enduvaWorkoutId)
        guard let all = try? await tagged(NSCompoundPredicate(andPredicateWithSubpredicates: [recent, enduva]))
        else { return [] }
        // Only the signed-in account's workouts: another account's saves on this device are never touched.
        let tagged = all.filter { workoutIds.contains($0.tag.workoutId) }
        let plans = HealthReconciliation.plans(for: tagged.map(\.tag))
        let doomed = Set(plans.flatMap(\.delete))
        let objects = tagged.filter { doomed.contains($0.tag.uuid) }.map(\.workout)
        guard isActive() else { return [] }
        if !objects.isEmpty { try? await store.delete(objects) }
        return plans
    }

    /// Asks once for writing and reading workouts; false when the request itself failed.
    private func authorize() async -> Bool {
        let workouts: Set = [HKObjectType.workoutType()]
        return (try? await store.requestAuthorization(toShare: workouts, read: workouts)) != nil
    }

    /// The Enduva-tagged workouts matching `predicate` with their tags and the Enduva app that saved each; throws when
    /// Health can't be read.
    private func tagged(_ predicate: NSPredicate) async throws -> [(workout: HKWorkout, tag: TaggedHealthWorkout)] {
        let query = HKSampleQueryDescriptor(predicates: [.workout(predicate)], sortDescriptors: [])
        let app = Bundle.main.bundleIdentifier ?? ""
        return try await query.result(for: store).compactMap { workout in
            TaggedHealthWorkout(
                uuid: workout.uuid, metadata: workout.metadata ?? [:],
                source: HealthSaveSource(bundleIdentifier: workout.sourceRevision.source.bundleIdentifier, app: app),
                startDate: workout.startDate
            ).map { (workout, $0) }
        }
    }
}
