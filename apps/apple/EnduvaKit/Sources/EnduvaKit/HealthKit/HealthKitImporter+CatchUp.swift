import Foundation
import os

/// Only counts and outcomes: never workout ids, locations, heart rate, or other health data.
private let log = Logger(subsystem: "de.enduva", category: "healthkit")

extension HealthKitImporter {
    struct CatchUpSession {
        var state: HealthKitImportState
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
        if let gate = await preflightGate() { return HealthKitCatchUpReport(status: gate) }

        // Pull first so we learn about any HealthKit activities already synced from another device/install.
        if await syncEngine.sync() == .signedOut {
            return HealthKitCatchUpReport(status: .signedOut)
        }

        do {
            var session = CatchUpSession(state: try stateStore.load())
            try await importAnchoredWorkouts(&session)
            let newRouteRanges = try await consumeAnchoredRoutes(&session)
            try await refreshLateArrivals(&session, routeRanges: newRouteRanges)
            return try await pushAndUpload(&session)
        } catch HealthKitImportError.consentRequired {
            return HealthKitCatchUpReport(status: .consentRequired)
        } catch {
            log.error("healthkit catch-up failed")
            return HealthKitCatchUpReport(status: .failed)
        }
    }

    func runReimport(workoutId: UUID) async -> HealthKitCatchUpReport {
        do {
            var session = CatchUpSession(state: try stateStore.load())
            if let record = try await healthStore.workout(by: workoutId) {
                try await processWorkout(record, session: &session)
                try stateStore.save(session.state)
            }
            return try await pushAndUpload(&session)
        } catch HealthKitImportError.consentRequired {
            return HealthKitCatchUpReport(status: .consentRequired)
        } catch {
            log.error("healthkit reimport failed")
            return HealthKitCatchUpReport(status: .failed)
        }
    }

    private func importAnchoredWorkouts(_ session: inout CatchUpSession) async throws {
        for _ in 0..<options.maxPages {
            guard await hasHealthDataConsent() else { throw HealthKitImportError.consentRequired }
            let page = try await healthStore.anchoredWorkouts(
                anchor: session.state.workoutAnchorData, limit: options.pageSize)
            for record in page.workouts {
                try await processWorkout(record, session: &session)
            }
            session.state.workoutAnchorData = page.newAnchorData
            try stateStore.save(session.state)
            if page.rawCount < options.pageSize { break }
        }
    }

    private func consumeAnchoredRoutes(_ session: inout CatchUpSession) async throws -> [HealthKitRouteRef] {
        var arrived: [HealthKitRouteRef] = []
        for _ in 0..<options.maxPages {
            guard await hasHealthDataConsent() else { throw HealthKitImportError.consentRequired }
            let page = try await healthStore.anchoredRoutes(
                anchor: session.state.routeAnchorData, limit: options.pageSize)
            arrived.append(contentsOf: page.routes)
            session.state.routeAnchorData = page.newAnchorData
            try stateStore.save(session.state)
            if page.rawCount < options.pageSize { break }
        }
        return arrived
    }

    private func refreshLateArrivals(
        _ session: inout CatchUpSession,
        routeRanges: [HealthKitRouteRef]
    ) async throws {
        let current = now()
        let lookbackCutoff = current.addingTimeInterval(-options.lateArrivalLookbackS)
        let recentCutoff = current.addingTimeInterval(-options.recentRefreshWindowS)

        let candidates = session.state.importedWorkouts.values.filter { entry in
            let overlapsRoute = routeRanges.contains { route in
                route.endDate >= entry.startedAt.addingTimeInterval(-60)
                    && route.startDate <= entry.endedAt.addingTimeInterval(60)
            }
            let missingExpected =
                entry.endedAt >= lookbackCutoff && ((entry.expectedRoute && !entry.hasRoute) || !entry.hasHeartRate)
            return overlapsRoute || missingExpected || entry.endedAt >= recentCutoff
        }

        for entry in candidates {
            guard await hasHealthDataConsent() else { throw HealthKitImportError.consentRequired }
            guard let record = try await healthStore.workout(by: entry.workoutId) else { continue }
            try await processWorkout(record, session: &session)
        }
        try stateStore.save(session.state)
    }

    private func processWorkout(_ record: HealthKitWorkoutRecord, session: inout CatchUpSession) async throws {
        let samples = try await healthStore.samples(for: record)
        guard
            let mapped = HealthKitWorkoutMapper.map(
                record: record, samples: samples, includeWalkingAsHike: options.includeWalkingAsHike)
        else { return }

        let fingerprint = try mapped.stream?.fingerprint()

        if var tracked = session.state.importedWorkouts[record.id] {
            guard let existing = try await syncEngine.item(ActivityEntity.self, id: tracked.activityId) else {
                // Deleted in Enduva (tombstone): delete wins, never resurrect automatically.
                return
            }
            try await applyUpdate(
                existing: existing, mapped: mapped, fingerprint: fingerprint, tracked: &tracked, session: &session)
            session.state.importedWorkouts[record.id] = tracked
            return
        }

        if let existing = try await existingActivity(externalId: record.id.uuidString.lowercased()) {
            var tracked = makeTracked(
                workoutId: record.id, activityId: existing.id, mapped: mapped,
                fingerprint: fingerprint, uploaded: false)
            try await applyUpdate(
                existing: existing, mapped: mapped, fingerprint: fingerprint, tracked: &tracked, session: &session)
            session.state.importedWorkouts[record.id] = tracked
            return
        }

        let activityId = try await syncEngine.create(ActivityEntity.self, mapped.activity)
        if let stream = mapped.stream { session.builtStreams[activityId] = stream }
        session.state.importedWorkouts[record.id] = makeTracked(
            workoutId: record.id, activityId: activityId, mapped: mapped,
            fingerprint: fingerprint, uploaded: mapped.stream == nil)
        session.imported += 1
    }

    private func applyUpdate(
        existing: SyncItem<ActivityData>,
        mapped: MappedHealthKitWorkout,
        fingerprint: String?,
        tracked: inout ImportedWorkoutState,
        session: inout CatchUpSession
    ) async throws {
        let merged = mapped.activity.mergingReimport(onto: existing.payload)
        var changed = false
        if merged != existing.payload {
            try await syncEngine.update(ActivityEntity.self, id: existing.id, merged)
            changed = true
        }
        let streamChanged = fingerprint != nil && fingerprint != tracked.streamFingerprint
        if streamChanged || (mapped.stream != nil && !tracked.streamUploaded) {
            if let stream = mapped.stream { session.builtStreams[existing.id] = stream }
            tracked.streamFingerprint = fingerprint
            tracked.streamUploaded = false
            if streamChanged { changed = true }
        }
        tracked.sport = merged.sport
        tracked.startedAt = merged.startedAt
        tracked.endedAt = merged.startedAt.addingTimeInterval(merged.durationS)
        tracked.distanceM = merged.distanceM
        tracked.expectedRoute = mapped.expectedRoute
        tracked.hasRoute = mapped.hasRoute
        tracked.hasHeartRate = mapped.hasHeartRate
        tracked.routePointCount = mapped.routePointCount
        tracked.heartRateSampleCount = mapped.heartRateSampleCount
        tracked.lastCheckedAt = now()
        if changed { session.updated += 1 }
    }

    private func pushAndUpload(_ session: inout CatchUpSession) async throws -> HealthKitCatchUpReport {
        guard await hasHealthDataConsent() else { return session.report(status: .consentRequired) }
        switch await syncEngine.sync() {
        case .signedOut:
            return session.report(status: .signedOut)
        case .offline:
            session.state.lastCatchUpAt = now()
            try stateStore.save(session.state)
            return session.report(status: .offline)
        case .failed:
            return session.report(status: .failed)
        case .synced:
            break
        }

        let uploadStatus = try await uploadPendingStreams(&session)
        session.state.lastCatchUpAt = now()
        try stateStore.save(session.state)
        let report = session.report(status: uploadStatus)
        log.info(
            "catch-up \(report.importedCount) imported, \(report.updatedCount) updated, \(report.streamsUploaded) streams"
        )
        return report
    }

    private func uploadPendingStreams(_ session: inout CatchUpSession) async throws -> HealthKitCatchUpStatus {
        var finalStatus: HealthKitCatchUpStatus = .completed
        let pendingIds = session.state.importedWorkouts.values.filter { !$0.streamUploaded }.map(\.workoutId)

        for workoutId in pendingIds {
            guard await hasHealthDataConsent() else { return .consentRequired }
            guard var entry = session.state.importedWorkouts[workoutId] else { continue }
            guard let item = try await syncEngine.item(ActivityEntity.self, id: entry.activityId), !item.pending else {
                continue
            }

            let stream = try await loadStream(workoutId: workoutId, activityId: entry.activityId, session: session)
            guard let stream else {
                entry.streamUploaded = true
                session.state.importedWorkouts[workoutId] = entry
                continue
            }

            let gzip = try stream.encodedGzip()
            guard gzip.count <= ActivityStreamPayload.maxUploadBytes else {
                entry.streamUploaded = true
                session.state.importedWorkouts[workoutId] = entry
                continue
            }

            if let failure = await uploadOne(
                activityId: entry.activityId, gzip: gzip, stream: stream, entry: &entry, session: &session)
            {
                if failure == .signedOut || failure == .consentRequired { return failure }
                finalStatus = failure
            } else {
                session.state.importedWorkouts[workoutId] = entry
            }
        }
        return finalStatus
    }

    private func loadStream(
        workoutId: UUID,
        activityId: UUID,
        session: CatchUpSession
    ) async throws -> ActivityStreamPayload? {
        if let cached = session.builtStreams[activityId] { return cached }
        guard let record = try await healthStore.workout(by: workoutId) else { return nil }
        let samples = try await healthStore.samples(for: record)
        return HealthKitStreamBuilder.build(startedAt: record.startedAt, endedAt: record.endedAt, samples: samples)
    }

    private func uploadOne(
        activityId: UUID,
        gzip: Data,
        stream: ActivityStreamPayload,
        entry: inout ImportedWorkoutState,
        session: inout CatchUpSession
    ) async -> HealthKitCatchUpStatus? {
        do {
            try await streamTransport.upload(activityId: activityId, gzipData: gzip)
        } catch {
            switch error {
            case .signedOut: return .signedOut
            case .consentRequired: return .consentRequired
            case .unavailable, .notFound: return .offline
            case .badRequest, .payloadTooLarge: return .failed
            }
        }
        entry.streamFingerprint = try? stream.fingerprint()
        entry.streamUploaded = true
        session.streamsUploaded += 1
        return nil
    }

    private func existingActivity(externalId: String) async throws -> SyncItem<ActivityData>? {
        let items = try await syncEngine.items(ActivityEntity.self)
        return items.first {
            $0.payload.source == .healthkit && $0.payload.externalId?.lowercased() == externalId
        }
    }

    private func makeTracked(
        workoutId: UUID,
        activityId: UUID,
        mapped: MappedHealthKitWorkout,
        fingerprint: String?,
        uploaded: Bool
    ) -> ImportedWorkoutState {
        let current = now()
        return ImportedWorkoutState(
            workoutId: workoutId,
            activityId: activityId,
            sport: mapped.activity.sport,
            startedAt: mapped.activity.startedAt,
            endedAt: mapped.activity.startedAt.addingTimeInterval(mapped.activity.durationS),
            distanceM: mapped.activity.distanceM,
            isIndoor: mapped.activity.subType == "indoor",
            expectedRoute: mapped.expectedRoute,
            hasRoute: mapped.hasRoute,
            hasHeartRate: mapped.hasHeartRate,
            routePointCount: mapped.routePointCount,
            heartRateSampleCount: mapped.heartRateSampleCount,
            streamFingerprint: fingerprint,
            streamUploaded: uploaded,
            importedAt: current,
            lastCheckedAt: current
        )
    }
}
