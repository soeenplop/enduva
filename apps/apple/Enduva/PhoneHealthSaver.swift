import EnduvaKit
import Foundation
import HealthKit

/// The iPhone's `HKWorkout` saves (task 2.9): a phone-only workout when it ends, and the fallback in the Watch's place.
/// Each save is tagged with the Enduva workout id, the recorder and a session id, so the import skips it, a retry
/// finds it, and the reconciliation can remove this app's duplicates (02-architecture → exactly-once).
@MainActor
final class PhoneHealthSaver: PhoneHealthSaving {
    private let store = HKHealthStore()
    /// How far back the reconciliation looks; a duplicate appears within HealthKit's sync delay, not weeks later.
    private static let window: TimeInterval = 30 * 24 * 60 * 60

    func save(workoutId: UUID, from start: Date, to end: Date, as recorder: HealthRecorder) async -> UUID? {
        guard HKHealthStore.isHealthDataAvailable(),
            (try? await store.requestAuthorization(toShare: [HKObjectType.workoutType()], read: [])) != nil
        else { return nil }
        let tagged = await tagged(
            HKQuery.predicateForObjects(
                withMetadataKey: HealthKitMetadataKeys.enduvaWorkoutId,
                allowedValues: [HealthKitMetadataKeys.workoutTag(workoutId)]))
        if let existing = HealthReconciliation.existingSave(of: workoutId, by: recorder, in: tagged.map(\.tag)) {
            return existing.uuid
        }
        let configuration = HKWorkoutConfiguration()
        configuration.activityType = .traditionalStrengthTraining
        configuration.locationType = .indoor
        let builder = HKWorkoutBuilder(healthStore: store, configuration: configuration, device: .local())
        do {
            try await builder.beginCollection(at: start)
            try await builder.addMetadata(
                HealthKitMetadataKeys.phoneRecording(workoutId: workoutId, recorder: recorder, session: UUID()))
            try await builder.endCollection(at: end)
            return try await builder.finishWorkout()?.uuid
        } catch {
            builder.discardWorkout()
            return nil
        }
    }

    func reconcile() async -> [HealthReconciliation.Plan] {
        guard HKHealthStore.isHealthDataAvailable() else { return [] }
        let recent = HKQuery.predicateForSamples(withStart: Date().addingTimeInterval(-Self.window), end: nil)
        let enduva = HKQuery.predicateForObjects(withMetadataKey: HealthKitMetadataKeys.enduvaWorkoutId)
        let tagged = await tagged(NSCompoundPredicate(andPredicateWithSubpredicates: [recent, enduva]))
        let plans = HealthReconciliation.plans(for: tagged.map(\.tag))
        let doomed = Set(plans.flatMap(\.delete))
        let objects = tagged.filter { doomed.contains($0.tag.uuid) }.map(\.workout)
        if !objects.isEmpty { try? await store.delete(objects) }
        return plans
    }

    /// The Enduva-tagged workouts matching `predicate` with their tags and the Enduva app that saved each.
    private func tagged(_ predicate: NSPredicate) async -> [(workout: HKWorkout, tag: TaggedHealthWorkout)] {
        let query = HKSampleQueryDescriptor(predicates: [.workout(predicate)], sortDescriptors: [])
        let found = (try? await query.result(for: store)) ?? []
        return found.compactMap { workout in
            TaggedHealthWorkout(
                uuid: workout.uuid, metadata: workout.metadata ?? [:],
                source: HealthSaveSource(
                    bundleIdentifier: workout.sourceRevision.source.bundleIdentifier,
                    app: Bundle.main.bundleIdentifier ?? ""),
                startDate: workout.startDate
            ).map { (workout, $0) }
        }
    }
}
