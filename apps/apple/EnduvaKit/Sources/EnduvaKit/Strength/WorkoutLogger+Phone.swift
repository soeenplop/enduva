import Foundation

/// The iPhone's saves to Apple Health (task 2.9): a phone-only workout, and a fallback in the Watch's place.
@MainActor
public protocol PhoneHealthSaving: AnyObject {
    /// Saves an `HKWorkout` for the Enduva workout from `start` to `end`, tagged with `recorder`, once: a save of the
    /// same recorder already in Health is returned instead (a retried save). Nil when Health refused or failed.
    func save(workoutId: UUID, from start: Date, to end: Date, as recorder: HealthRecorder) async -> UUID?
    /// Reconciles the Enduva-tagged workouts in Health: deletes this app's duplicates and returns the plans.
    func reconcile() async -> [HealthReconciliation.Plan]
}

extension WorkoutLogger {
    /// Carries out the iPhone's part of the save authority (`HealthSaveAuthority`): saves every finished phone-only
    /// workout, and in the Watch's place every workout the Watch reported `lost`; then reconciles Health so exactly one
    /// `HKWorkout` per Enduva workout remains, and points each workout at the one that stays.
    @MainActor
    public func settleOnPhone(health: any PhoneHealthSaving) async throws {
        for item in try await engine.items(WorkoutEntity.self) {
            guard case .save(let recorder) = HealthSaveAuthority.phoneAction(for: item.payload) else { continue }
            try await save(item, as: recorder, health: health)
        }
        for plan in await health.reconcile() {
            guard var workout = try await engine.item(WorkoutEntity.self, id: plan.workoutId)?.payload else { continue }
            let owner: WorkoutData.healthkitSaveOwnerPayload = plan.keep.recorder == .watch ? .watch : .iphone
            guard
                workout.healthkitWorkoutUuid != plan.keep.uuid.wire || workout.healthkitStatus != .saved
                    || workout.healthkitSaveOwner != owner
            else { continue }
            (workout.healthkitStatus, workout.healthkitWorkoutUuid) = (.saved, plan.keep.uuid.wire)
            workout.healthkitSaveOwner = owner
            try await engine.update(WorkoutEntity.self, id: plan.workoutId, workout)
        }
    }

    /// "Save to Health from iPhone": the user's explicit fallback while the Watch's outcome is unknown, after a
    /// warning. Should the Watch's save turn up later, the reconciliation removes this one.
    @MainActor
    public func saveFromPhone(_ id: UUID, health: any PhoneHealthSaving) async throws {
        guard let item = try await engine.item(WorkoutEntity.self, id: id),
            HealthSaveAuthority.phoneAction(for: item.payload) == .pending
        else { return }
        try await save(item, as: .iphoneFallback, health: health)
    }

    @MainActor
    private func save(
        _ item: SyncItem<WorkoutData>, as recorder: HealthRecorder, health: any PhoneHealthSaving
    ) async throws {
        var workout = item.payload
        guard let end = workout.endedAt else { return }
        guard let saved = await health.save(workoutId: item.id, from: workout.startedAt, to: end, as: recorder) else {
            // A phone-only workout Health refused is lost; a fallback is tried again with the next settle.
            guard recorder == .iphone else { return }
            workout.healthkitStatus = .lost
            try await engine.update(WorkoutEntity.self, id: item.id, workout)
            return
        }
        (workout.healthkitStatus, workout.healthkitWorkoutUuid) = (.saved, saved.wire)
        workout.healthkitSaveOwner = .iphone
        try await engine.update(WorkoutEntity.self, id: item.id, workout)
    }
}
