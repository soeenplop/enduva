import EnduvaKit
import Foundation
import Testing

@testable import Enduva

/// `HealthSyncController.loadAccount` binds the profile and consent reads to the session current when it starts: a
/// result that arrives after another account signed in configures nothing (no store opened, no client created).
@MainActor struct HealthSyncControllerTests {
    @Test func aSessionSwitchDuringTheProfileLoadConfiguresNothing() async throws {
        let auth = signedInAsA()
        let controller = HealthSyncController(healthStore: UnavailableHealthStore())
        let result = await controller.loadAccount(
            auth: auth, consents: ConsentsModel(auth: auth),
            loadProfile: { _ in
                await switchToB(auth)
                return .loaded(profileA, etag: "\"1-x\"")
            },
            loadConsents: { Issue.record("the stale profile must stop the load") })
        #expect(result == nil && controller.accountId == nil)
    }

    @Test func aSessionSwitchDuringTheConsentLoadConfiguresNothing() async throws {
        let auth = signedInAsA()
        let controller = HealthSyncController(healthStore: UnavailableHealthStore())
        let result = await controller.loadAccount(
            auth: auth, consents: ConsentsModel(auth: auth),
            loadProfile: { _ in .loaded(profileA, etag: "\"1-x\"") },
            loadConsents: { await switchToB(auth) })
        #expect(result == nil && controller.accountId == nil)
        #expect(auth.state == .signedIn(email: "b@example.test"))
    }

    @Test func anUnchangedSessionConfiguresTheProfilesAccount() async throws {
        let auth = signedInAsA()
        let controller = HealthSyncController(healthStore: UnavailableHealthStore())
        let result = await controller.loadAccount(
            auth: auth, consents: ConsentsModel(auth: auth),
            loadProfile: { _ in .loaded(profileA, etag: "\"1-x\"") }, loadConsents: {})
        #expect(result != nil && controller.accountId == UUID(uuidString: profileA.id))
        await controller.invalidate()
    }

    @Test func aSessionSwitchWhileConfiguringPublishesNothing() async throws {
        let auth = signedInAsA()
        let controller = HealthSyncController(
            healthStore: UnavailableHealthStore(onAuthorizationState: { await switchToB(auth) }))
        let result = await controller.loadAccount(
            auth: auth, consents: ConsentsModel(auth: auth),
            loadProfile: { _ in .loaded(profileA, etag: "\"1-x\"") }, loadConsents: {})
        #expect(result == nil)
        #expect(auth.state == .signedIn(email: "b@example.test"))
        await controller.invalidate()
    }

    @Test func loadingActivitiesSyncsTheServersActivitiesWithoutHealthKit() async throws {
        let auth = signedInAsA()
        let activityId = UUID()
        let controller = HealthSyncController(
            healthStore: UnavailableHealthStore(), syncTransport: try OneActivityServer(activityId: activityId))
        _ = await controller.loadAccount(
            auth: auth, consents: ConsentsModel(auth: auth),
            loadProfile: { _ in .loaded(profileA, etag: "\"1-x\"") }, loadConsents: {})
        #expect(controller.authorizationState == .unavailable && controller.activities.isEmpty)
        await controller.loadActivities(auth: auth, consents: ConsentsModel(auth: auth))
        #expect(controller.activities.map(\.id) == [activityId])
        await controller.invalidate()
    }

    @Test func anEditOrDeleteThatCantBeSentIsKeptOnTheDevice() async throws {
        let auth = signedInAsA()
        let consents = ConsentsModel(auth: auth)
        let activityId = UUID()
        let controller = HealthSyncController(
            healthStore: UnavailableHealthStore(), syncTransport: try OneActivityServer(activityId: activityId))
        _ = await controller.loadAccount(
            auth: auth, consents: consents, loadProfile: { _ in .loaded(profileA, etag: "\"1-x\"") },
            loadConsents: {})
        await controller.loadActivities(auth: auth, consents: consents)
        var edit = ActivityEdit(try #require(controller.activities.first).payload)
        edit.title = "Lake loop"

        // The edit lacks consent and the server takes no deletes, so both changes wait in the outbox.
        #expect(await controller.updateActivity(id: activityId, edit, auth: auth) == .savedOnDevice)
        #expect(controller.activities.map(\.payload.title) == ["Lake loop"])
        #expect(controller.activities.first?.pending == true)
        #expect(await controller.deleteActivity(id: activityId, auth: auth) == .savedOnDevice)
        #expect(controller.activities.isEmpty)
        // An activity the store doesn't have can't change.
        #expect(await controller.deleteActivity(id: activityId, auth: auth) == .failed)
        await controller.invalidate()
    }

    @Test func anEditStagedDuringPullReportsThatItIsStillQueued() async throws {
        let auth = signedInAsA()
        let consents = ConsentsModel(auth: auth)
        let activityId = UUID()
        let server = try OneActivityServer(activityId: activityId)
        let controller = HealthSyncController(healthStore: UnavailableHealthStore(), syncTransport: server)
        await controller.configure(accountId: UUID(), session: auth.sessionId, auth: auth, consents: consents)
        await controller.syncActivities(auth: auth)
        var edit = ActivityEdit(try #require(controller.activities.first).payload)
        edit.title = "Lake loop"

        await server.holdNextPull()
        async let refresh = controller.sync(auth: auth)
        let clock = ContinuousClock()
        let pullDeadline = clock.now + .seconds(5)
        while await !server.isPullHeld, clock.now < pullDeadline {
            try? await clock.sleep(for: .milliseconds(10))
        }
        let pullWasHeld = await server.isPullHeld
        #expect(pullWasHeld)

        let save = Task { await controller.updateActivity(id: activityId, edit, auth: auth) }
        let session = auth.sessionId
        let stagingDeadline = clock.now + .seconds(5)
        while controller.activities.first?.pending != true, clock.now < stagingDeadline {
            try? await clock.sleep(for: .milliseconds(10))
        }
        #expect(controller.activities.first?.pending == true)
        // Give the save time to finish refreshing its local state and enter sync while the pull is held.
        try? await clock.sleep(for: .milliseconds(50))
        await server.releasePullAsSignedOut()

        // Only a save that joined the held pull sees its signed-out outcome and rejects the session.
        // A separate sync would stop at the consent check and also return savedOnDevice.
        _ = await refresh
        #expect(await save.value == .savedOnDevice)
        #expect(!auth.isSessionActive(session))
        #expect(controller.activities.first?.pending == true)
        await controller.invalidate()
    }

    @Test func savingAnOpenEditPreservesFieldsFromARefresh() async throws {
        let auth = signedInAsA()
        let consents = ConsentsModel(auth: auth)
        let activityId = UUID()
        let accountId = UUID()
        let server = try OneActivityServer(activityId: activityId)
        let controller = HealthSyncController(healthStore: UnavailableHealthStore(), syncTransport: server)
        await controller.configure(accountId: accountId, session: auth.sessionId, auth: auth, consents: consents)
        await controller.syncActivities(auth: auth)
        let original = try #require(controller.activities.first).payload
        var edit = ActivityEdit(original)
        edit.title = "  Lake loop "
        edit.rpe = nil

        var refreshed = original
        refreshed.description = "Updated on the web"
        refreshed.distanceM = 12_000
        try await server.publish(refreshed)
        await controller.syncActivities(auth: auth)
        try #require(controller.activities.first?.version == 2)

        #expect(await controller.updateActivity(id: activityId, edit, auth: auth) == .savedOnDevice)
        let saved = try #require(controller.activities.first)
        #expect(saved.version == 3 && saved.pending)
        refreshed.title = "Lake loop"
        refreshed.rpe = nil
        #expect(saved.payload == refreshed)
        await controller.invalidate()
        let store = try SyncEngine(
            container: SyncEngine.container(account: accountId), account: accountId, transport: server)
        let queued = try await store.pendingMutations(of: [ActivityEntity.key])
        let mutation = try #require(queued.first)
        #expect(mutation.baseVersion == 2)
        let payload = try #require(mutation.payload)
        #expect(try ActivityEntity.decode(payload) == refreshed)
    }

    /// The nutrition widgets' snapshot goes when an account switch starts (#668): a setup for the next account that
    /// never completes leaves nothing readable, and a late write of the previous account's diary is dropped.
    @Test func anAccountSwitchClearsTheWidgetSnapshotBeforeTheNextAccountIsSetUp() async throws {
        let auth = signedInAsA()
        let controller = HealthSyncController(healthStore: UnavailableHealthStore())
        let store = NutritionWidgetStore(
            file: FileManager.default.temporaryDirectory.appending(path: "widget-\(UUID()).json"))
        controller.nutritionWidget = NutritionWidgetPublisher(store: store) {}
        let accountA = try #require(UUID(uuidString: profileA.id))
        await controller.configure(
            accountId: accountA, session: auth.sessionId, auth: auth, consents: ConsentsModel(auth: auth))
        let snapshotA = NutritionWidgetSnapshot(
            account: accountA, date: "2026-12-15", kcal: 900, proteinG: 0, carbsG: 0, fatG: 0, waterMl: 0, targets: nil)
        controller.nutritionWidget.publish(snapshotA, targetsKnown: true)
        #expect(store.read() == snapshotA)
        let sessionA = auth.sessionId
        await switchToB(auth)
        // B's setup runs with a session that is no longer current, so it never opens B's diary.
        await controller.configure(
            accountId: UUID(), session: sessionA, auth: auth, consents: ConsentsModel(auth: auth))
        #expect(store.read() == nil)
        controller.nutritionWidget.publish(snapshotA, targetsKnown: true)
        #expect(store.read() == nil)
    }

    /// A cold launch, offline, opens the account the widget snapshot belongs to: the snapshot and its targets stay,
    /// and the diary's first write keeps the targets it can't read (#668).
    @Test func aColdLaunchOfTheSameAccountKeepsTheWidgetSnapshotAndItsTargets() async throws {
        let auth = signedInAsA()
        let accountA = try #require(UUID(uuidString: profileA.id))
        let store = NutritionWidgetStore(
            file: FileManager.default.temporaryDirectory.appending(path: "widget-\(UUID()).json"))
        let targets = NutritionWidgetSnapshot.Targets(kcal: 2_400, proteinG: 140, carbsG: 280, fatG: 80)
        let stored = NutritionWidgetSnapshot(
            account: accountA, date: DiaryMath.day(.now), kcal: 0, proteinG: 0, carbsG: 0, fatG: 0, waterMl: 0,
            targets: targets)
        try store.write(stored)
        let controller = HealthSyncController(healthStore: UnavailableHealthStore())
        controller.nutritionWidget = NutritionWidgetPublisher(store: store) {}
        await controller.configure(
            accountId: accountA, session: auth.sessionId, auth: auth, consents: ConsentsModel(auth: auth))
        #expect(store.read() == stored)
        await controller.nutrition?.publishWidget()
        #expect(controller.nutrition != nil && store.read()?.targets == targets)
        await controller.invalidate()
    }

    private let profileA = Profile(
        id: UUID().uuidString.lowercased(), goals: [], locale: .en, localeChosen: true, timeZone: "Europe/Berlin",
        loadModel: "trimp", role: .user, version: 1)

    /// Account A is signed in; Auth answers any sign-in with account B's session.
    private func signedInAsA() -> AuthModel {
        let config = AppConfig(
            supabaseURL: URL(string: "https://auth.example.test")!, publishableKey: "sb_publishable_test",
            api: APIEnvironment(baseURL: URL(string: "https://api.example.test")!),
            webOrigin: URL(string: "https://app.example.test")!, turnstileSiteKey: "site-key",
            oauthCallbackURL: URL(string: "de.enduva.app://auth-callback")!)
        let api = AuthAPI(config: config) { request in
            let expiry = Int(Date().timeIntervalSince1970 + 3600)
            let body =
                #"{"access_token":"token-B","refresh_token":"ref-B","expires_at":\#(expiry),"#
                + #""user":{"email":"b@example.test"}}"#
            return (
                Data(body.utf8),
                HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            )
        }
        let tokensA = AuthTokens(
            accessToken: "token-A", refreshToken: "ref-A", expiresAt: .distantFuture, email: "a@example.test")
        return AuthModel(auth: api, store: InMemoryTokenStore(tokensA))
    }

    /// A signs out and B signs in while a load of A's session is suspended.
    private func switchToB(_ auth: AuthModel) async {
        auth.sessionRejected()
        try? await auth.signIn(email: "b@example.test", password: "secret", captchaToken: "token")
    }
}

/// A sync server holding one activity uploaded on the web.
private actor OneActivityServer: SyncTransport {
    private var record: SyncRecord
    private var shouldHoldPull = false
    private var heldPull: CheckedContinuation<Void, Never>?

    init(activityId: UUID) throws {
        let activity = ActivityData(
            sport: .run, startedAt: Date(timeIntervalSince1970: 1_795_996_800), timeZone: "UTC", durationS: 3600,
            distanceM: 10_000, rpe: 6, source: .manual, laps: [])
        record = SyncRecord(
            entity: ActivityEntity.key, id: activityId, version: 1, deleted: false,
            data: try ActivityEntity.encode(activity))
    }

    func publish(_ activity: ActivityData) throws {
        record = SyncRecord(
            entity: record.entity, id: record.id, version: record.version + 1, deleted: false,
            data: try ActivityEntity.encode(activity))
    }

    var isPullHeld: Bool { heldPull != nil }

    func holdNextPull() { shouldHoldPull = true }

    func releasePullAsSignedOut() {
        shouldHoldPull = false
        heldPull?.resume()
        heldPull = nil
    }

    func push(_ mutations: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult] { [] }
    func pull(cursor: String?, limit: Int) async throws(SyncTransportError) -> SyncChanges {
        if shouldHoldPull {
            shouldHoldPull = false
            await withCheckedContinuation { heldPull = $0 }
            throw .signedOut
        }
        let next = "c\(record.version)"
        return SyncChanges(changes: cursor == next ? [] : [record], cursor: next, hasMore: false)
    }
    func snapshot(page: String?) async throws(SyncTransportError) -> SyncSnapshotPage {
        SyncSnapshotPage(records: [record], nextPage: nil, cursor: "c\(record.version)")
    }
}

private struct UnavailableHealthStore: HealthKitStoreProtocol {
    let isAvailable = false
    /// Runs while the controller reads the authorization state, i.e. inside `configure`.
    var onAuthorizationState: @MainActor @Sendable () async -> Void = {}

    func authorizationState() async -> HealthKitAuthorizationState {
        await onAuthorizationState()
        return .unavailable
    }
    func requestAuthorization() async throws {}
    func anchoredWorkouts(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredWorkoutsPage {
        HealthKitAnchoredWorkoutsPage(workouts: [], newAnchorData: nil)
    }
    func anchoredRoutes(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredRoutesPage {
        HealthKitAnchoredRoutesPage(routes: [], newAnchorData: nil)
    }
    func workout(by id: UUID) async throws -> HealthKitWorkoutRecord? { nil }
    func samples(
        for workout: HealthKitWorkoutRecord,
        checkpoint: @escaping HealthKitReadCheckpoint
    ) async throws -> HealthKitWorkoutSamples { .empty }
}
