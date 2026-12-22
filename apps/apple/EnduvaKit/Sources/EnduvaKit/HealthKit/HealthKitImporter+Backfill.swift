import Foundation

extension HealthKitImporter {
    /// Imports, once per raised `HealthKitImportState.currentWorkoutTypesVersion`, the past workouts of the added types. The workout anchor has
    /// moved past them, so this pass reads all workouts again with its own anchor, checkpointed per page so an
    /// interrupted pass resumes. Only untracked workouts of the added types are processed: tracked ones are already
    /// imported, and `processWorkout` adopts an activity with the same HealthKit id, so nothing is duplicated.
    /// A scan that reads no workout from another app leaves the backfill pending and starts it over: with workout read
    /// access off, HealthKit still returns the workouts Enduva wrote and hides all others, and marking that done would
    /// hide the past workouts for good once access returns. Without such a workout it runs again on a later catch-up.
    func backfillAddedWorkoutTypes(_ session: inout CatchUpSession) async throws {
        guard session.state.workoutTypesVersion < HealthKitImportState.currentWorkoutTypesVersion else { return }
        var sawOtherApp = false
        for _ in 0..<options.maxPages {
            try await ensureActiveAndConsented()
            let page = try await healthStore.anchoredWorkouts(
                anchor: session.state.backfillAnchorData, limit: options.pageSize)
            try await ensureActiveAndConsented()
            for record in page.workouts where Self.needsBackfill(record, state: session.state) {
                try await processWorkout(record, session: &session)
            }
            try await ensureActiveAndConsented()
            if page.workouts.contains(where: { !$0.isEnduvaOriginated }) { sawOtherApp = true }
            session.state.backfillAnchorData = page.newAnchorData
            if page.rawCount < options.pageSize {
                // No other app's workout in this pass: no evidence of read access, so it stays pending from the start.
                if sawOtherApp { session.state.workoutTypesVersion = HealthKitImportState.currentWorkoutTypesVersion }
                session.state.backfillAnchorData = nil
            }
            try stateStore.save(session.state)
            if page.rawCount < options.pageSize { return }
        }
    }

    /// Queues, once per raised `HealthKitImportState.currentSamplesVersion`, every imported workout for a refresh that
    /// reads its samples again. The queue survives an interrupted pass; only changed streams are uploaded.
    func queueOutdatedSamples(_ session: inout CatchUpSession) throws {
        guard session.state.samplesVersion < HealthKitImportState.currentSamplesVersion else { return }
        session.state.pendingRouteWorkoutIds.formUnion(session.state.importedWorkouts.keys)
        session.state.samplesVersion = HealthKitImportState.currentSamplesVersion
        try stateStore.save(session.state)
    }

    static func needsBackfill(_ record: HealthKitWorkoutRecord, state: HealthKitImportState) -> Bool {
        guard case .other = record.sportKind else { return false }
        return state.importedWorkouts[record.id] == nil
    }
}
