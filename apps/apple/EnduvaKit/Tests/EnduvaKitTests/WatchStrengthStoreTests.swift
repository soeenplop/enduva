import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

/// A Watch session's access token: `sub` is the account, as Auth issues it.
private func watchToken(account: UUID) -> String {
    let claims = #"{"sub":"\#(account.uuidString.lowercased())","email":"sam@example.test"}"#
    let payload = Data(claims.utf8).base64EncodedString().replacingOccurrences(of: "=", with: "")
    return "header.\(payload).signature"
}

private func consents(healthData granted: Bool) -> String {
    let version = granted ? #""2026-11-draft""# : "null"
    let at = granted ? #""2026-11-29T10:00:00.000Z""# : "null"
    return #"{"consents":[{"purpose":"health_data","granted":\#(granted),"consentVersion":\#(version),"#
        + #""grantedAt":\#(at),"currentVersion":"2026-11-draft"}]}"#
}

/// In the API suite: each test has its own `APIStub.Server`, which answers the consent reads; sync goes to a
/// `FakeSyncServer`.
extension APIClientTests {
    private func watchStore(
        sync: FakeSyncServer, deleted: @escaping (UUID) -> Void = { _ in },
        defaults: UserDefaults = UserDefaults(suiteName: UUID().uuidString)!
    ) -> (WatchStrengthStore, AuthModel) {
        let tokens = InMemoryTokenStore(
            AuthTokens(
                accessToken: watchToken(account: account), refreshToken: "r", expiresAt: .distantFuture,
                email: "sam@example.test"))
        let auth = AuthModel(auth: AuthStub { _ in (204, "") }.api(server.config), store: tokens)
        let store = WatchStrengthStore(
            auth: auth, consents: ConsentsModel(auth: auth), defaults: defaults,
            open: { account, _, canPush, ticket in
                let engine = try SyncEngine(
                    container: SyncEngine.inMemoryContainer(), account: account, transport: sync, canPush: canPush)
                let catalog = ExerciseCatalog(remote: StubExerciseSearch([]), file: nil, ticket: ticket)
                return .init(engine: engine, catalog: catalog)
            },
            deleteData: deleted)
        return (store, auth)
    }

    @Test func theWatchOpensItsAccountsStoreOfflineAndLogsAWatchOnlyWorkout() async throws {
        let (store, _) = watchStore(sync: FakeSyncServer())
        let opened = try #require(store.open())
        #expect(opened.account == account)
        #expect(server.request == nil)

        let id = try await opened.logger.start(title: "Legs", recording: .watchOnly)
        let workout = try #require(try await opened.logger.workout(id)?.workout)
        #expect(workout.source == .watch && workout.recordingMode == .watch_only)
        #expect(workout.healthkitSaveOwner == .watch && workout.healthkitStatus == .recording)
        // The same session reuses the store.
        #expect(store.open()?.logger.engine === opened.logger.engine)
    }

    /// The acceptance check in miniature: logged with the phone off and no network, sent later, a lost answer
    /// retried, and the server holds each row once.
    @Test func aWorkoutLoggedOfflineSyncsLaterExactlyOnce() async throws {
        server.answer = (200, consents(healthData: true))
        let sync = FakeSyncServer()
        await sync.setOffline(true)
        let (store, _) = watchStore(sync: sync)
        let logger = try #require(store.open()?.logger)
        let id = try await logger.start(title: "Push", recording: .watchOnly)
        let exercise = try await logger.addExercise(.v7(), to: id)
        let set = try #require(try await logger.workout(id)?.exercises.first?.sets.first)
        try await logger.setCompleted(set.id, true)
        try await logger.recordHealth(id, RecordedHealth(status: .saved, workoutUUID: .v7(), avgHeartRate: 120))
        try await logger.finish(id)
        #expect(await store.sync() == .offline)

        await sync.setOffline(false)
        await sync.loseNextPushReply()
        #expect(await store.sync() == .offline)
        #expect(await store.sync() == .synced)
        #expect(await store.sync() == .synced)

        let rows = await sync.rows
        #expect(rows.keys.filter { $0.entity == WorkoutEntity.key }.map(\.id) == [id])
        #expect(rows.keys.filter { $0.entity == WorkoutExerciseEntity.key }.map(\.id) == [exercise])
        #expect(rows.keys.filter { $0.entity == WorkoutSetEntity.key }.count == 1)
        // The retry after the lost answer was answered from the delivery log, not applied again.
        #expect(await sync.pushes.joined().contains(where: \.duplicate))
        let synced = try #require(try await logger.workout(id)?.workout)
        #expect(synced.healthkitStatus == .saved && synced.avgHeartRate == 120 && synced.endedAt != nil)
    }

    @Test func withoutTheHealthDataConsentTheWorkoutStaysOnTheWatch() async throws {
        server.answer = (200, consents(healthData: false))
        let sync = FakeSyncServer()
        let (store, _) = watchStore(sync: sync)
        _ = try await store.open()?.logger.start(title: "Legs", recording: .watchOnly)
        #expect(await store.sync() == .consentRequired)
        #expect(await sync.rows.isEmpty)
        #expect(try await store.open()?.logger.engine.pendingCount() == 1)
    }

    @Test func aRevokedWatchSignsOutAndTheWipeDeletesTheAccountsData() async throws {
        server.answer = (401, #"{"type":"about:blank","title":"Unauthorized","status":401,"code":"device_revoked"}"#)
        let defaults = UserDefaults(suiteName: UUID().uuidString)!
        var deleted: [UUID] = []
        let (store, auth) = watchStore(sync: FakeSyncServer(), deleted: { deleted.append($0) }, defaults: defaults)
        auth.onSessionEnded = { store.wipe() }
        #expect(store.open() != nil)
        #expect(await store.sync() == nil)
        #expect(auth.state == .signedOut && deleted == [account])
        #expect(store.open() == nil)

        // After a relaunch, before the store was opened, the wipe still finds the account.
        let (relaunched, _) = watchStore(sync: FakeSyncServer(), deleted: { deleted.append($0) }, defaults: defaults)
        _ = relaunched.open()
        let (again, _) = watchStore(sync: FakeSyncServer(), deleted: { deleted.append($0) }, defaults: defaults)
        again.wipe()
        #expect(deleted == [account, account])
    }

    @Test func readsTheAccountFromTheAccessToken() {
        let auth = AuthModel(
            auth: AuthStub { _ in (204, "") }.api(server.config),
            store: InMemoryTokenStore(
                AuthTokens(
                    accessToken: watchToken(account: account), refreshToken: "r", expiresAt: .distantFuture,
                    email: "")))
        #expect(auth.accountId == account)
        #expect(model.accountId == nil)
    }
}

@Suite struct WatchExerciseNamesTests {
    /// A search that also answers single exercises by id.
    struct ByIdSearch: ExerciseSearching {
        let exercises: [ExerciseInfo]
        func search(_: String) async throws -> [ExerciseInfo] { [] }
        func exercise(_ id: UUID) async -> ExerciseInfo? { exercises.first { $0.id == id } }
    }

    @Test func looksUpTheNamesOfARoutinesExercisesItNeverSearchedFor() async {
        let squat = ExerciseInfo(id: .v7(), name: "Back Squat")
        let unknown = UUID.v7()
        let catalog = ExerciseCatalog(remote: ByIdSearch(exercises: [squat]), file: nil)
        #expect(await catalog.names(resolving: [squat.id, unknown]) == [squat.id: "Back Squat"])
        #expect(await catalog.names() == [squat.id: "Back Squat"])
    }

    /// Answers the first lookup at once and holds the second until `release()`.
    actor HeldSearch: ExerciseSearching {
        let exercises: [ExerciseInfo]
        private var held: CheckedContinuation<Void, Never>?
        private var waiting: CheckedContinuation<Void, Never>?
        private var lookups = 0

        init(_ exercises: [ExerciseInfo]) { self.exercises = exercises }

        func search(_: String) async throws -> [ExerciseInfo] { [] }

        func exercise(_ id: UUID) async -> ExerciseInfo? {
            lookups += 1
            if lookups > 1 {
                await withCheckedContinuation {
                    held = $0
                    waiting?.resume()
                }
            }
            return exercises.first { $0.id == id }
        }

        func untilHeld() async {
            if held == nil { await withCheckedContinuation { waiting = $0 } }
        }

        func release() { held?.resume() }
    }

    @Test func aLookupInFlightAtTheWipeDoesNotRecreateTheCacheFile() async throws {
        let (squat, bench) = (ExerciseInfo(id: .v7(), name: "Back Squat"), ExerciseInfo(id: .v7(), name: "Bench"))
        let file = FileManager.default.temporaryDirectory.appending(path: "exercises-\(UUID()).json")
        defer { try? FileManager.default.removeItem(at: file) }
        let generation = SessionGeneration()
        let remote = HeldSearch([squat, bench])
        let catalog = ExerciseCatalog(remote: remote, file: file, ticket: generation.ticket)
        _ = await catalog.names(resolving: [squat.id])
        #expect(FileManager.default.fileExists(atPath: file.path()))

        let lookup = Task { await catalog.names(resolving: [bench.id]) }
        await remote.untilHeld()
        // The wipe: the generation ends, then the file is deleted.
        generation.advance()
        try FileManager.default.removeItem(at: file)
        await remote.release()
        _ = await lookup.value
        #expect(!FileManager.default.fileExists(atPath: file.path()))
        #expect(await catalog.names()[bench.id] == nil)
    }
}
