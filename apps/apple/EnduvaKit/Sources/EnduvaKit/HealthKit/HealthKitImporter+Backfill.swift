import Foundation

extension HealthKitImporter {
    /// Imports, once per raised `HealthKitImportState.currentWorkoutTypesVersion`, the past workouts of the added types. The workout anchor has
    /// moved past them, so this pass reads all workouts again with its own anchor, checkpointed per page so an
    /// interrupted pass resumes. Only untracked workouts of the added types are processed: tracked ones are already
    /// imported, and `processWorkout` adopts an activity with the same HealthKit id, so nothing is duplicated.
    /// A scan that reads no workout at all leaves the backfill pending: HealthKit answers an app whose workout read
    /// access is off with an empty page, and marking that done would hide the past workouts for good once access
    /// returns. Without any workout it simply runs again (one empty query) on a later catch-up.
    func backfillAddedWorkoutTypes(_ session: inout CatchUpSession) async throws {
        guard session.state.workoutTypesVersion < HealthKitImportState.currentWorkoutTypesVersion else { return }
        for _ in 0..<options.maxPages {
            try await ensureActiveAndConsented()
            let page = try await healthStore.anchoredWorkouts(
                anchor: session.state.backfillAnchorData, limit: options.pageSize)
            try await ensureActiveAndConsented()
            for record in page.workouts where Self.needsBackfill(record, state: session.state) {
                try await processWorkout(record, session: &session)
            }
            try await ensureActiveAndConsented()
            // Nothing read from the start: no evidence of read access, so nothing is saved and it stays pending.
            if session.state.backfillAnchorData == nil && page.rawCount == 0 { return }
            session.state.backfillAnchorData = page.newAnchorData
            if page.rawCount < options.pageSize {
                session.state.workoutTypesVersion = HealthKitImportState.currentWorkoutTypesVersion
                session.state.backfillAnchorData = nil
            }
            try stateStore.save(session.state)
            if page.rawCount < options.pageSize { return }
        }
    }

    static func needsBackfill(_ record: HealthKitWorkoutRecord, state: HealthKitImportState) -> Bool {
        guard case .other = record.sportKind else { return false }
        return state.importedWorkouts[record.id] == nil
    }
}
