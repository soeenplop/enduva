import Foundation

/// The iPhone's saves to Apple Health (task 2.9): a phone-only workout, and a fallback in the Watch's place.
@MainActor
public protocol PhoneHealthSaving: AnyObject {
    /// Saves an `HKWorkout` for the Enduva workout from `start` to `end`, tagged with `recorder`, once: a save of the
    /// same recorder already in Health is returned instead (a retried save).
    func save(workoutId: UUID, from start: Date, to end: Date, as recorder: HealthRecorder) async -> PhoneHealthSave
    /// Reconciles the Enduva-tagged workouts in Health of the Enduva workouts `workoutIds` (the signed-in account's):
    /// deletes this app's duplicates and returns the plans.
    func reconcile(workoutIds: Set<UUID>) async -> [HealthReconciliation.Plan]
}

/// The outcome of an iPhone save.
public enum PhoneHealthSave: Equatable, Sendable {
    case saved(UUID)
    /// Health is unavailable or the user denied saving workouts: nothing was or will be written.
    case refused
    /// Not known: Health couldn't be read to look for an earlier save, the save failed and may still be retried, or
    /// the session ended meanwhile. The next settle tries again and finds a save that went through.
    case unknown
}

extension WorkoutLogger {
    /// Carries out the iPhone's part of the save authority (`HealthSaveAuthority`): saves every finished phone-only
    /// workout, and in the Watch's place every workout the Watch reported `lost`; then reconciles Health so exactly one
    /// `HKWorkout` per Enduva workout remains, and points each workout at the one that stays.
    @MainActor
    public func settleOnPhone(health: any PhoneHealthSaving) async throws {
        let items = try await engine.items(WorkoutEntity.self)
        for item in items {
            guard case .save = HealthSaveAuthority.phoneAction(for: item.payload) else { continue }
            try await save(item.id, health: health) { workout in
                guard case .save(let recorder) = HealthSaveAuthority.phoneAction(for: workout) else { return nil }
                return recorder
            }
        }
        for plan in await health.reconcile(workoutIds: Set(items.map(\.id))) {
            let (keep, byWatch) = (plan.keep.uuid.wire, plan.keep.recorder == .watch)
            try await engine.modify(WorkoutEntity.self, id: plan.workoutId) { workout in
                // An iPhone save never stands in for a recording the Watch still owns: it may save yet, or saved one
                // this iPhone can't read (workout read access denied). Only the Watch's own save repoints it.
                guard byWatch || workout.healthkitSaveOwner != .watch else { return false }
                let owner: WorkoutData.healthkitSaveOwnerPayload = byWatch ? .watch : .iphone
                guard
                    workout.healthkitWorkoutUuid != keep || workout.healthkitStatus != .saved
                        || workout.healthkitSaveOwner != owner
                else { return false }
                (workout.healthkitStatus, workout.healthkitWorkoutUuid, workout.healthkitSaveOwner) = (
                    .saved, keep, owner
                )
                return true
            }
        }
    }

    /// "Save to Health from iPhone": the user's explicit fallback while the Watch's outcome is unknown, after a
    /// warning. The Watch stays the save authority until it settles: should its save turn up, the reconciliation
    /// removes this one; should it report `lost`, the settle takes this save over.
    @MainActor
    public func saveFromPhone(_ id: UUID, health: any PhoneHealthSaving) async throws {
        try await save(id, health: health) { workout in
            HealthSaveAuthority.phoneAction(for: workout) == .pending ? .iphoneFallback : nil
        }
    }

    /// Saves the workout `id` as the recorder `decide` picks from its current state (nil: nothing to save), and
    /// records the outcome on the workout as it is after the save, field by field: a Watch report or an edit that
    /// arrived meanwhile stays. One decision per workout at a time, from reading the workout through Health's lookup
    /// and write to the outcome: a manual fallback and the takeover after a `lost` report never both write; the second
    /// finds the first's save (or nothing left to do).
    @MainActor
    private func save(
        _ id: UUID, health: any PhoneHealthSaving, decide: @escaping @MainActor (WorkoutData) -> HealthRecorder?
    ) async throws {
        try await healthSaves.run(id) {
            guard let item = try await engine.item(WorkoutEntity.self, id: id), let recorder = decide(item.payload),
                let end = item.payload.endedAt
            else { return }
            try await record(
                await health.save(workoutId: id, from: item.payload.startedAt, to: end, as: recorder), of: id,
                as: recorder)
        }
    }

    @MainActor
    private func record(_ outcome: PhoneHealthSave, of id: UUID, as recorder: HealthRecorder) async throws {
        try await engine.modify(WorkoutEntity.self, id: id) { workout in
            switch (outcome, recorder, workout.healthkitSaveOwner, workout.healthkitStatus) {
            case (.saved(let uuid), .iphone, .iphone, .recording):
                (workout.healthkitStatus, workout.healthkitWorkoutUuid) = (.saved, uuid.wire)
            // Health refused a phone-only workout: lost. A fallback is tried again with the next settle.
            case (.refused, .iphone, .iphone, .recording):
                workout.healthkitStatus = .lost
            // The takeover after the Watch's `lost`.
            case (.saved(let uuid), .iphoneFallback, .watch, .lost):
                (workout.healthkitStatus, workout.healthkitWorkoutUuid) = (.saved, uuid.wire)
                workout.healthkitSaveOwner = .iphone
            // The user's fallback while the Watch may still save: it stays the authority and still settles (status
            // and owner stay); the workout only notes the fallback. The Watch's report replaces it either way.
            case (.saved(let uuid), .iphoneFallback, .watch, .recording):
                workout.healthkitWorkoutUuid = uuid.wire
            default:
                // A Watch report that arrived during the save, or an outcome to try again: nothing to record.
                return false
            }
            return true
        }
    }
}
