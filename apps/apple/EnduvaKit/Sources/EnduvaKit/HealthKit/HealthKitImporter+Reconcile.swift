import Foundation

extension HealthKitImporter {
    /// Reconciles tracked HealthKit workouts with the local `SyncEngine` state after a pull or push:
    /// - marks synced rows as `confirmedOnServer = true`,
    /// - adopts the real server activity when a local create was rejected (e.g. duplicate `externalId` from another
    ///   device), and
    /// - schedules unconfirmed rejected creates (e.g. `consent_required`) for retry rather than stranding them as
    ///   tombstones.
    func reconcileTrackedStates(_ session: inout CatchUpSession) async throws {
        var changed = false
        let workoutIds = Array(session.state.importedWorkouts.keys)
        for workoutId in workoutIds {
            guard var tracked = session.state.importedWorkouts[workoutId] else { continue }
            let rowState = try await syncEngine.rowState(ActivityEntity.self, id: tracked.activityId)
            switch rowState {
            case .live:
                if let item = try await syncEngine.item(ActivityEntity.self, id: tracked.activityId),
                    !item.pending, !tracked.confirmedOnServer
                {
                    tracked.confirmedOnServer = true
                    session.state.importedWorkouts[workoutId] = tracked
                    changed = true
                }
            case .deleted:
                // Confirmed tombstone: delete wins; never resurrect automatically.
                if !tracked.confirmedOnServer {
                    tracked.confirmedOnServer = true
                    session.state.importedWorkouts[workoutId] = tracked
                    changed = true
                }
            case .absent:
                if let adopted = try await existingActivity(externalId: workoutId.uuidString.lowercased()) {
                    tracked.activityId = adopted.id
                    tracked.confirmedOnServer = true
                    tracked.needsRemoteStreamCheck = true
                    tracked.streamUploaded = false
                    session.state.importedWorkouts[workoutId] = tracked
                    changed = true
                } else if !tracked.confirmedOnServer {
                    // Local create was discarded/rejected before reaching the server (e.g. consent_required).
                    session.state.importedWorkouts.removeValue(forKey: workoutId)
                    session.state.pendingRetryWorkoutIds.insert(workoutId)
                    changed = true
                }
            }
        }
        if changed { try stateStore.save(session.state) }
    }

    func processWorkout(_ record: HealthKitWorkoutRecord, session: inout CatchUpSession) async throws {
        try await ensureActiveAndConsented()
        let samples = try await healthStore.samples(for: record) { try await self.ensureActiveAndConsented() }
        try await ensureActiveAndConsented()
        guard
            let mapped = HealthKitWorkoutMapper.map(
                record: record, samples: samples, includeWalkingAsHike: options.includeWalkingAsHike)
        else { return }

        let fingerprint = try mapped.stream?.fingerprint()
        let externalId = record.id.uuidString.lowercased()

        if var tracked = session.state.importedWorkouts[record.id] {
            let rowState = try await syncEngine.rowState(ActivityEntity.self, id: tracked.activityId)
            if rowState == .deleted { return }
            if let existing = try await syncEngine.item(ActivityEntity.self, id: tracked.activityId) {
                try await applyUpdate(
                    existing: existing, mapped: mapped, fingerprint: fingerprint, tracked: &tracked, session: &session)
                session.state.importedWorkouts[record.id] = tracked
                return
            }
            if tracked.confirmedOnServer {
                // Previously confirmed row was purged on server; never resurrect.
                return
            }
            session.state.importedWorkouts.removeValue(forKey: record.id)
        }

        if let existing = try await existingActivity(externalId: externalId) {
            var tracked = makeTracked(
                workoutId: record.id, activityId: existing.id, mapped: mapped,
                flags: TrackingFlags(
                    fingerprint: fingerprint, uploaded: mapped.stream == nil, confirmed: true, needsRemoteCheck: true))
            try await applyUpdate(
                existing: existing, mapped: mapped, fingerprint: fingerprint, tracked: &tracked, session: &session)
            session.state.importedWorkouts[record.id] = tracked
            return
        }

        try await ensureActiveAndConsented()
        let activityId = try await syncEngine.create(ActivityEntity.self, mapped.activity)
        if let stream = mapped.stream { session.builtStreams[activityId] = stream }
        session.state.importedWorkouts[record.id] = makeTracked(
            workoutId: record.id, activityId: activityId, mapped: mapped,
            flags: TrackingFlags(
                fingerprint: fingerprint, uploaded: mapped.stream == nil, confirmed: false, needsRemoteCheck: false))
        session.imported += 1
    }

    func applyUpdate(
        existing: SyncItem<ActivityData>,
        mapped: MappedHealthKitWorkout,
        fingerprint: String?,
        tracked: inout ImportedWorkoutState,
        session: inout CatchUpSession
    ) async throws {
        try await ensureActiveAndConsented()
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
        tracked.hasRoute = tracked.hasRoute || mapped.hasRoute
        tracked.hasHeartRate = tracked.hasHeartRate || mapped.hasHeartRate
        tracked.routePointCount = max(tracked.routePointCount, mapped.routePointCount)
        tracked.heartRateSampleCount = max(tracked.heartRateSampleCount, mapped.heartRateSampleCount)
        tracked.lastCheckedAt = now()
        if changed { session.updated += 1 }
    }

    func uploadPendingStreams(_ session: inout CatchUpSession) async throws -> HealthKitCatchUpStatus {
        var finalStatus: HealthKitCatchUpStatus = .completed
        let pendingIds = session.state.importedWorkouts.values.filter { !$0.streamUploaded }.map(\.workoutId)

        for workoutId in pendingIds {
            guard let failure = try await uploadPendingStream(workoutId: workoutId, session: &session) else { continue }
            if failure == .signedOut || failure == .consentRequired { return failure }
            finalStatus = failure
        }
        return finalStatus
    }

    /// Uploads the stream of one imported workout. Returns a failure status, or `nil` when the workout is done or
    /// can be skipped for now.
    private func uploadPendingStream(
        workoutId: UUID,
        session: inout CatchUpSession
    ) async throws -> HealthKitCatchUpStatus? {
        try await ensureActiveAndConsented()
        guard var entry = session.state.importedWorkouts[workoutId] else { return nil }
        guard let item = try await syncEngine.item(ActivityEntity.self, id: entry.activityId), !item.pending else {
            return nil
        }
        entry.confirmedOnServer = true

        let stream = try await loadStream(workoutId: workoutId, activityId: entry.activityId, session: session)
        try await ensureActiveAndConsented()
        guard let stream else {
            entry.streamUploaded = true
            session.state.importedWorkouts[workoutId] = entry
            return nil
        }

        if entry.needsRemoteStreamCheck {
            if let outcome = await reconcileRemoteStream(stream: stream, entry: &entry) { return outcome }
            if entry.streamUploaded {
                session.state.importedWorkouts[workoutId] = entry
                return nil
            }
        }

        let gzip = try stream.encodedGzip()
        guard gzip.count <= ActivityStreamPayload.maxUploadBytes else {
            entry.streamUploaded = true
            session.state.importedWorkouts[workoutId] = entry
            return nil
        }

        try await ensureActiveAndConsented()
        if let failure = await uploadOne(
            activityId: entry.activityId, gzip: gzip, stream: stream, entry: &entry, session: &session)
        {
            return failure
        }
        session.state.importedWorkouts[workoutId] = entry
        return nil
    }

    /// Checks whether the server already holds a richer stream (e.g. GPS uploaded by another device) so an adopted
    /// partial snapshot never overwrites it. Runs before every replacement upload of an adopted activity, since the
    /// remote stream can change between passes. Returns an error status if the check failed, or `nil` when resolved.
    private func reconcileRemoteStream(
        stream: ActivityStreamPayload,
        entry: inout ImportedWorkoutState
    ) async -> HealthKitCatchUpStatus? {
        let remote: RemoteActivityStreamInfo?
        do {
            remote = try await streamTransport.existingStreamInfo(activityId: entry.activityId)
        } catch {
            return mapUploadError(error)
        }
        guard let remote else { return nil }
        if remote.hasRoutePolyline || remote.channels.contains("lat") {
            entry.hasRoute = true
        }
        if !Self.shouldReplaceRemoteStream(local: stream, remote: remote) {
            // Deliberately superseded by the richer remote stream: this fingerprint never needs uploading.
            entry.streamFingerprint = try? stream.fingerprint()
            entry.streamUploaded = true
        }
        return nil
    }

    /// Keeps the remote stream only where it has coverage the local one lacks: a channel (or the route) missing
    /// locally, or more rows. Otherwise the local stream is uploaded, so a late sample that lands in an existing row
    /// (same channels, same row count) still reaches the server. A partial local snapshot (e.g. HR-only without GPS)
    /// never overwrites a remote stream that has GPS.
    static func shouldReplaceRemoteStream(local: ActivityStreamPayload, remote: RemoteActivityStreamInfo) -> Bool {
        let localChannels = local.presentChannels
        if remote.hasRoutePolyline && (!localChannels.contains("lat") || !localChannels.contains("lng")) {
            return false
        }
        return localChannels.isSuperset(of: remote.channels) && local.time.count >= remote.sampleCount
    }

    private func loadStream(
        workoutId: UUID,
        activityId: UUID,
        session: CatchUpSession
    ) async throws -> ActivityStreamPayload? {
        if let cached = session.builtStreams[activityId] { return cached }
        guard let record = try await healthStore.workout(by: workoutId) else { return nil }
        try await ensureActiveAndConsented()
        let samples = try await healthStore.samples(for: record) { try await self.ensureActiveAndConsented() }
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
            return mapUploadError(error)
        }
        entry.streamFingerprint = try? stream.fingerprint()
        entry.streamUploaded = true
        session.streamsUploaded += 1
        return nil
    }

    private func mapUploadError(_ error: ActivityStreamUploadError) -> HealthKitCatchUpStatus {
        switch error {
        case .signedOut: .signedOut
        case .consentRequired: .consentRequired
        case .unavailable, .notFound: .offline
        case .badRequest, .payloadTooLarge: .failed
        }
    }

    func existingActivity(externalId: String) async throws -> SyncItem<ActivityData>? {
        let items = try await syncEngine.items(ActivityEntity.self)
        return items.first {
            $0.payload.source == .healthkit && $0.payload.externalId?.lowercased() == externalId
        }
    }

    struct TrackingFlags {
        let fingerprint: String?
        let uploaded: Bool
        let confirmed: Bool
        let needsRemoteCheck: Bool
    }

    func makeTracked(
        workoutId: UUID,
        activityId: UUID,
        mapped: MappedHealthKitWorkout,
        flags: TrackingFlags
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
            streamFingerprint: flags.fingerprint,
            streamUploaded: flags.uploaded,
            confirmedOnServer: flags.confirmed,
            needsRemoteStreamCheck: flags.needsRemoteCheck,
            importedAt: current,
            lastCheckedAt: current
        )
    }
}
