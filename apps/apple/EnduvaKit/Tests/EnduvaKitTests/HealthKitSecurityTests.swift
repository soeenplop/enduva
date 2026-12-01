import Foundation
import Testing

@testable import EnduvaKit

private final class AtomicFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var state: Bool
    init(_ initial: Bool) { state = initial }
    var value: Bool { lock.withLock { state } }
    func set(_ next: Bool) { lock.withLock { state = next } }
}

private actor AsyncGate {
    private var enteredContinuation: CheckedContinuation<Void, Never>?
    private var releaseContinuation: CheckedContinuation<Void, Never>?
    private var entered = false
    private var released = false

    func arriveAndWait() async {
        entered = true
        enteredContinuation?.resume()
        enteredContinuation = nil
        if released { return }
        await withCheckedContinuation { continuation in releaseContinuation = continuation }
    }

    func waitUntilArrived() async {
        if entered { return }
        await withCheckedContinuation { continuation in enteredContinuation = continuation }
    }

    func release() {
        released = true
        releaseContinuation?.resume()
        releaseContinuation = nil
    }
}

private func makeSampleRun(start: Date) -> HealthKitWorkoutRecord {
    HealthKitWorkoutRecord(
        id: UUID(), sportKind: .running, isIndoor: false, startedAt: start, endedAt: start.addingTimeInterval(1200),
        activeDurationS: 1200, timeZoneIdentifier: "Europe/Berlin", totalDistanceM: 4000, deviceName: "Apple Watch")
}

/// Security tests for Findings 1 & 2: session-bound transports/importers prevent cross-account leaks, and GDPR
/// consent withdrawal stops foreground catch-up, mid-fetch staging, sync batches, and stream uploads.
@Suite struct HealthKitSecurityTests {
    private let baseNow = Date(timeIntervalSince1970: 1_800_080_000)

    @Test @MainActor func sessionClientRefusesToTransmitAfterAccountSwitch() async throws {
        let server = APIStub.server()
        let tokensA = AuthTokens(
            accessToken: "token-account-A", refreshToken: "ref-A",
            expiresAt: Date().addingTimeInterval(3600), email: "a@example.com")
        let authStub = AuthStub { _ in (200, session("token-account-B", refresh: "ref-B", email: "b@example.com")) }
        let auth = AuthModel(auth: authStub.api(server.config), store: InMemoryTokenStore(tokensA))
        let sessionA = auth.sessionId
        let syncTransportA = APISyncTransport(client: auth.sessionClient(forSession: sessionA))
        let streamTransportA = APIActivityStreamTransport(client: auth.sessionClient(forSession: sessionA))

        // Account A signs out and account B signs in with a new session.
        await auth.signOut()
        try await auth.signIn(email: "b@example.com", password: "secret", captchaToken: "tok")
        #expect(auth.sessionId != sessionA && !auth.isSessionActive(sessionA))

        let mutation = SyncMutation(
            mutationId: UUID(), entity: ActivityEntity.key, entityId: UUID(), op: .upsert, baseVersion: nil,
            payload: Data(#"{"sport":"run"}"#.utf8), clientTime: baseNow)
        await #expect(throws: SyncTransportError.signedOut) { try await syncTransportA.push([mutation]) }
        let gzip = try ActivityStreamPayload(time: [0, 1], heartRate: [140, 145]).encodedGzip()
        await #expect(throws: ActivityStreamUploadError.signedOut) {
            try await streamTransportA.upload(activityId: UUID(), gzipData: gzip)
        }
        // Zero sync or stream HTTP requests left the device under account B's credentials.
        #expect(server.request == nil && server.authorization == nil)
    }

    /// A withdrawal that lands while the client awaits a token refresh: the gates before the send already passed, so
    /// the client's own check after the token stops the request.
    @Test @MainActor func withdrawalDuringTokenRefreshStopsTheSend() async throws {
        let server = APIStub.server()
        let consent = AtomicFlag(true)
        let expiring = AuthTokens(
            accessToken: "old", refreshToken: "ref", expiresAt: Date().addingTimeInterval(10), email: "a@example.com")
        let authStub = AuthStub { _ in
            consent.set(false)
            return (200, session("fresh", refresh: "ref-2", email: "a@example.com"))
        }
        let auth = AuthModel(auth: authStub.api(server.config), store: InMemoryTokenStore(expiring))
        let sessionId = auth.sessionId
        let admit = HealthDataSendGate.admission(
            isSessionActive: { await MainActor.run { auth.isSessionActive(sessionId) } },
            hasConsent: { consent.value })
        let client = auth.sessionClient(forSession: sessionId, admit: admit)
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: APISyncTransport(client: client),
            now: { baseNow }, canPush: { _ in consent.value })
        let run = makeSampleRun(start: baseNow.addingTimeInterval(-1800))
        try await engine.create(
            ActivityEntity.self, try #require(HealthKitWorkoutMapper.map(record: run, samples: .empty)?.activity))

        #expect(await engine.sync() == .consentRequired)
        #expect(authStub.requests.count == 1 && !consent.value)
        #expect(try await engine.pendingCount() == 1)
        let gzip = try ActivityStreamPayload(time: [0, 1], heartRate: [140, 145]).encodedGzip()
        await #expect(throws: ActivityStreamUploadError.consentRequired) {
            try await APIActivityStreamTransport(client: client).upload(activityId: UUID(), gzipData: gzip)
        }
        // Nothing reached the API.
        #expect(server.request == nil)
    }

    @Test func accountSwitchDuringSuspendedCatchUpNeverStagesOrTransmitsData() async throws {
        let server = FakeSyncServer()
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { baseNow })
        let store = MockHealthKitStore(authState: .requested)
        let streams = MockActivityStreamTransport()
        let gate = AsyncGate()
        let sessionActive = AtomicFlag(true)

        let start = baseNow.addingTimeInterval(-1800)
        await store.addWorkout(
            makeSampleRun(start: start),
            samples: HealthKitWorkoutSamples(
                heartRateBpm: [HealthKitQuantityPoint(startDate: start.addingTimeInterval(10), value: 150)]))
        await store.setOnSamplesFetch { await gate.arriveAndWait() }

        let importer = HealthKitImporter(
            healthStore: store, syncEngine: engine, streamTransport: streams,
            stateStore: InMemoryHealthKitImportStateStore(),
            hasHealthDataConsent: { true },
            isSessionActive: { sessionActive.value },
            now: { baseNow }
        )

        let catchUpTask = Task { await importer.catchUp() }
        await gate.waitUntilArrived()

        // Account A signs out while sample fetch is suspended; invalidate importer and release the read.
        sessionActive.set(false)
        await importer.invalidate()
        await gate.release()

        let report = await catchUpTask.value
        let uploads = await streams.uploads
        #expect(report.status == .signedOut)
        #expect(try await engine.items(ActivityEntity.self).isEmpty)
        #expect(await server.pushes.isEmpty && uploads.isEmpty)
    }

    @Test func consentRefreshFailureAndMidFetchWithdrawalStopStagingAndTransmission() async throws {
        let server = FakeSyncServer()
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { baseNow })
        let store = MockHealthKitStore(authState: .requested)
        let streams = MockActivityStreamTransport()
        let stateStore = InMemoryHealthKitImportStateStore()
        let consent = AtomicFlag(true)
        let refreshedConsent = AtomicFlag(false)
        await store.addWorkout(makeSampleRun(start: baseNow.addingTimeInterval(-1800)))

        let importer = HealthKitImporter(
            healthStore: store, syncEngine: engine, streamTransport: streams, stateStore: stateStore,
            hasHealthDataConsent: { consent.value },
            refreshHealthDataConsent: { refreshedConsent.value },
            now: { baseNow }
        )

        // Remote withdrawal or failed refresh stops catch-up BEFORE reading HealthKit.
        let blocked = await importer.catchUp()
        let workoutQueries = await store.anchoredWorkoutsCallCount
        #expect(blocked.status == .consentRequired && workoutQueries == 0)

        // Now consent starts granted, then is withdrawn while sample fetch is suspended.
        refreshedConsent.set(true)
        let gate = AsyncGate()
        await store.setOnSamplesFetch { await gate.arriveAndWait() }
        let catchUpTask = Task { await importer.catchUp() }
        await gate.waitUntilArrived()
        consent.set(false)
        await gate.release()

        let midWithdraw = await catchUpTask.value
        let uploads = await streams.uploads
        #expect(midWithdraw.status == .consentRequired)
        // The HealthKit queries after the suspended one never run.
        #expect(await store.followUpSampleQueryCount == 0)
        #expect(try await engine.items(ActivityEntity.self).isEmpty)
        #expect(try stateStore.load().workoutAnchorData == nil)
        #expect(await server.pushes.isEmpty && uploads.isEmpty)
    }

    @Test func consentWithdrawalBetweenSyncPushBatchesStopsSubsequentBatches() async throws {
        let server = FakeSyncServer()
        let consent = AtomicFlag(true)
        let pushCount = AtomicFlag(false)
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { baseNow },
            canPush: { _ in
                if !consent.value { return false }
                if pushCount.value { consent.set(false) }
                pushCount.set(true)
                return consent.value
            }
        )
        // Queue 101 notes so push requires 2 batches (100 + 1).
        for index in 0..<101 {
            try await engine.create(Note.self, note("item-\(index)"))
        }
        let outcome = await engine.sync()
        #expect(outcome == .consentRequired)
        #expect(await server.pushes.count == 1)
        #expect(try await engine.pendingCount() == 1)
    }

    @Test func consentWithdrawalBeforeStreamUploadPreventsTransmission() async throws {
        let server = FakeSyncServer()
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { baseNow })
        let store = MockHealthKitStore(authState: .requested)
        let streams = MockActivityStreamTransport()
        let consent = AtomicFlag(true)
        let start = baseNow.addingTimeInterval(-1800)
        let workout = makeSampleRun(start: start)
        let payload = try #require(HealthKitWorkoutMapper.map(record: workout, samples: .empty)?.activity)
        let activityId = try await engine.create(ActivityEntity.self, payload)
        #expect(await engine.sync() == .synced)

        // Pre-populate a synced activity with a pending stream (rebuilt via loadStream).
        await store.addWorkout(
            workout,
            samples: HealthKitWorkoutSamples(
                heartRateBpm: [HealthKitQuantityPoint(startDate: start.addingTimeInterval(20), value: 150)]))
        let stateStore = InMemoryHealthKitImportStateStore(
            HealthKitImportState(
                workoutAnchorData: Data("1".utf8),
                importedWorkouts: [
                    workout.id: ImportedWorkoutState(
                        workoutId: workout.id, activityId: activityId, sport: .run, startedAt: start,
                        endedAt: start.addingTimeInterval(1200), distanceM: 4000, isIndoor: false, expectedRoute: true,
                        hasRoute: false, hasHeartRate: true, routePointCount: 0, heartRateSampleCount: 1,
                        streamFingerprint: nil, streamUploaded: false, confirmedOnServer: true,
                        importedAt: baseNow, lastCheckedAt: baseNow)
                ]))
        // Withdraw consent during loadStream's sample fetch so uploadOne is never reached.
        let gate = AsyncGate()
        await store.setOnSamplesFetch {
            await gate.arriveAndWait()
        }
        let importer = HealthKitImporter(
            healthStore: store, syncEngine: engine, streamTransport: streams, stateStore: stateStore,
            hasHealthDataConsent: { consent.value }, now: { baseNow })
        let task = Task { await importer.catchUp() }
        await gate.waitUntilArrived()
        consent.set(false)
        await gate.release()

        let report = await task.value
        let uploads = await streams.uploads
        #expect(report.status == .consentRequired && uploads.isEmpty)
    }
}
