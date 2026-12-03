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
        var activity = try #require(controller.activities.first).payload
        activity.title = "Lake loop"

        // The server takes nothing (`OneActivityServer.push`), so both changes wait in the outbox.
        #expect(await controller.updateActivity(id: activityId, activity, auth: auth) == .savedOnDevice)
        #expect(controller.activities.map(\.payload.title) == ["Lake loop"])
        #expect(controller.activities.first?.pending == true)
        #expect(await controller.deleteActivity(id: activityId, auth: auth) == .savedOnDevice)
        #expect(controller.activities.isEmpty)
        // An activity the store doesn't have can't change.
        #expect(await controller.deleteActivity(id: activityId, auth: auth) == .failed)
        await controller.invalidate()
    }

    private let profileA = Profile(
        id: UUID().uuidString.lowercased(), goals: [], locale: .en, timeZone: "Europe/Berlin", role: .user, version: 1)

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
private struct OneActivityServer: SyncTransport {
    let record: SyncRecord

    init(activityId: UUID) throws {
        let activity = ActivityData(
            sport: .run, startedAt: Date(timeIntervalSince1970: 1_795_996_800), timeZone: "UTC", durationS: 3600,
            distanceM: 10_000, source: .manual, laps: [])
        record = SyncRecord(
            entity: ActivityEntity.key, id: activityId, version: 1, deleted: false,
            data: try ActivityEntity.encode(activity))
    }

    func push(_ mutations: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult] { [] }
    func pull(cursor: String?, limit: Int) async throws(SyncTransportError) -> SyncChanges {
        SyncChanges(changes: cursor == nil ? [record] : [], cursor: "c1", hasMore: false)
    }
    func snapshot(page: String?) async throws(SyncTransportError) -> SyncSnapshotPage {
        SyncSnapshotPage(records: [record], nextPage: nil, cursor: "c1")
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
