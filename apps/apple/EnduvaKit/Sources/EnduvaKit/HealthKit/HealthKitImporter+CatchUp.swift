import Foundation
import os

/// Only counts and outcomes: never workout ids, locations, heart rate, or other health data.
private let log = Logger(subsystem: "de.enduva", category: "healthkit")

extension HealthKitImporter {
    struct CatchUpSession {
        var state: HealthKitImportState
        var requestedWorkout: UUID?
        var imported = 0
        var updated = 0
        var streamsUploaded = 0
        var builtStreams: [UUID: ActivityStreamPayload] = [:]

        func report(status: HealthKitCatchUpStatus) -> HealthKitCatchUpReport {
            let pendingRoutes = state.importedWorkouts.values.filter { $0.routeStatus == .delayed }.count
            return HealthKitCatchUpReport(
                status: status,
                importedCount: imported,
                updatedCount: updated,
                streamsUploaded: streamsUploaded,
                pendingRouteCount: pendingRoutes
            )
        }
    }

    func runCatchUp() async -> HealthKitCatchUpReport {
        if let gate = await preflightGate(refreshConsent: true) {
            return HealthKitCatchUpReport(status: gate)
        }

        // Pull first so we learn about any HealthKit activities already synced from another device/install.
        switch await syncEngine.sync() {
        case .signedOut:
            return HealthKitCatchUpReport(status: .signedOut)
        case .consentRequired:
            return HealthKitCatchUpReport(status: .consentRequired)
        case .synced, .offline, .failed:
            break
        }

        do {
            try await ensureActiveAndConsented()
            if let zoneSource {
                try await HeartRateZoneSync.refresh(
                    read: { await self.healthStore.preferredHeartRateZones() },
                    load: { await zoneSource.load() },
                    check: { try await self.ensureActiveAndConsented() },
                    save: { date, zones in
                        _ = await zoneSource.save(
                            validFrom: date, update: .init(hrZoneBoundaries: zones, appleHealth: true))
                    })
                try await ensureActiveAndConsented()
            }
            var session = CatchUpSession(state: try stateStore.load())
            try await reconcileTrackedStates(&session)
            try await retryPendingWorkouts(&session)
            try await importAnchoredWorkouts(&session)
            try await backfillAddedWorkoutTypes(&session)
            try await importAnchoredVo2max(&session)
            try await consumeAnchoredRoutes(&session)
            try await refreshLateArrivals(&session)
            return try await pushAndUpload(&session)
        } catch HealthKitImportError.sessionEnded {
            return HealthKitCatchUpReport(status: .signedOut)
        } catch HealthKitImportError.consentRequired {
            return HealthKitCatchUpReport(status: .consentRequired)
        } catch is CancellationError {
            return HealthKitCatchUpReport(status: .signedOut)
        } catch {
            log.error("healthkit catch-up failed")
            return HealthKitCatchUpReport(status: .failed)
        }
    }

    func runReimport(workoutId: UUID) async -> HealthKitCatchUpReport {
        do {
            try await ensureActiveAndConsented()
            var session = CatchUpSession(state: try stateStore.load())
            try await reconcileTrackedStates(&session)
            if let record = try await healthStore.workout(by: workoutId) {
                try await ensureActiveAndConsented()
                session.requestedWorkout = workoutId
                // A manual route check also repairs a missing server stream with an unchanged fingerprint.
                // Merge against the current remote samples before replacing anything.
                session.state.importedWorkouts[workoutId]?.needsRemoteStreamCheck = true
                session.state.importedWorkouts[workoutId]?.streamUploaded = false
                try await processWorkout(record, session: &session)
                try stateStore.save(session.state)
            }
            return try await pushAndUpload(&session)
        } catch HealthKitImportError.sessionEnded {
            return HealthKitCatchUpReport(status: .signedOut)
        } catch HealthKitImportError.consentRequired {
            return HealthKitCatchUpReport(status: .consentRequired)
        } catch is CancellationError {
            return HealthKitCatchUpReport(status: .signedOut)
        } catch {
            log.error("healthkit reimport failed")
            return HealthKitCatchUpReport(status: .failed)
        }
    }

    private func retryPendingWorkouts(_ session: inout CatchUpSession) async throws {
        let retryIds = Array(session.state.pendingRetryWorkoutIds)
        for workoutId in retryIds {
            try await ensureActiveAndConsented()
            guard let record = try await healthStore.workout(by: workoutId) else {
                session.state.pendingRetryWorkoutIds.remove(workoutId)
                continue
            }
            try await ensureActiveAndConsented()
            try await processWorkout(record, session: &session)
            session.state.pendingRetryWorkoutIds.remove(workoutId)
            try stateStore.save(session.state)
        }
    }

    private func importAnchoredWorkouts(_ session: inout CatchUpSession) async throws {
        for _ in 0..<options.maxPages {
            try await ensureActiveAndConsented()
            let page = try await healthStore.anchoredWorkouts(
                anchor: session.state.workoutAnchorData, limit: options.pageSize)
            try await ensureActiveAndConsented()
            for record in page.workouts {
                try await processWorkout(record, session: &session)
            }
            try await ensureActiveAndConsented()
            session.state.workoutAnchorData = page.newAnchorData
            try stateStore.save(session.state)
            if page.rawCount < options.pageSize { break }
        }
    }

    /// Consumes anchored routes and atomically checkpoints both the new route anchor and every affected workout ID
    /// into `pendingRouteWorkoutIds` so a subsequent refresh failure never loses the trigger.
    private func consumeAnchoredRoutes(_ session: inout CatchUpSession) async throws {
        for _ in 0..<options.maxPages {
            try await ensureActiveAndConsented()
            let page = try await healthStore.anchoredRoutes(
                anchor: session.state.routeAnchorData, limit: options.pageSize)
            try await ensureActiveAndConsented()
            for route in page.routes {
                let overlapping = session.state.importedWorkouts.values.filter { entry in
                    route.endDate >= entry.startedAt.addingTimeInterval(-60)
                        && route.startDate <= entry.endedAt.addingTimeInterval(60)
                }
                for entry in overlapping {
                    session.state.pendingRouteWorkoutIds.insert(entry.workoutId)
                }
            }
            session.state.routeAnchorData = page.newAnchorData
            try stateStore.save(session.state)
            if page.rawCount < options.pageSize { break }
        }
    }

    private func refreshLateArrivals(_ session: inout CatchUpSession) async throws {
        let current = now()
        let lookbackCutoff = current.addingTimeInterval(-options.lateArrivalLookbackS)
        let recentCutoff = current.addingTimeInterval(-options.recentRefreshWindowS)

        let candidates = session.state.importedWorkouts.values.filter { entry in
            let hasPendingRoute = session.state.pendingRouteWorkoutIds.contains(entry.workoutId)
            let missingExpected =
                entry.endedAt >= lookbackCutoff && ((entry.expectedRoute && !entry.hasRoute) || !entry.hasHeartRate)
            return hasPendingRoute || missingExpected || entry.endedAt >= recentCutoff
        }

        for entry in candidates {
            try await ensureActiveAndConsented()
            guard let record = try await healthStore.workout(by: entry.workoutId) else {
                session.state.pendingRouteWorkoutIds.remove(entry.workoutId)
                try stateStore.save(session.state)
                continue
            }
            try await ensureActiveAndConsented()
            try await processWorkout(record, session: &session)
            session.state.pendingRouteWorkoutIds.remove(entry.workoutId)
            try stateStore.save(session.state)
        }
    }

    private func pushAndUpload(_ session: inout CatchUpSession) async throws -> HealthKitCatchUpReport {
        try await ensureActiveAndConsented()
        switch await syncEngine.sync() {
        case .signedOut:
            return session.report(status: .signedOut)
        case .consentRequired:
            return session.report(status: .consentRequired)
        case .offline:
            session.state.lastCatchUpAt = now()
            try stateStore.save(session.state)
            return session.report(status: .offline)
        case .failed:
            return session.report(status: .failed)
        case .synced:
            break
        }

        try await ensureActiveAndConsented()
        try await reconcileTrackedStates(&session)
        let uploadStatus = try await uploadPendingStreams(&session)
        session.state.lastCatchUpAt = now()
        try stateStore.save(session.state)
        let report = session.report(status: uploadStatus)
        log.info(
            "catch-up \(report.importedCount) imported, \(report.updatedCount) updated, \(report.streamsUploaded) streams"
        )
        return report
    }
}
