import EnduvaKit
import Foundation
import Observation

/// How a user's change of an activity went.
enum ActivityChange: Equatable {
    /// Stored and sent to the server.
    case synced
    /// Stored on this device and waiting to be sent: offline, without health-data consent or the sync failed.
    case savedOnDevice
    /// Not stored: nothing changed.
    case failed
}

/// App-level coordinator owning the signed-in user's `SyncEngine` and `HealthKitImporter`, pinned to one auth session
/// generation so sign-out or account switching immediately invalidates in-flight HealthKit, sync, and stream work.
@MainActor @Observable
final class HealthSyncController {
    enum Notice: Equatable {
        case consentRequired
        case unavailable
        case offline
        case failed
    }

    private(set) var authorizationState: HealthKitAuthorizationState
    private(set) var isWorking = false
    private(set) var lastReport: HealthKitCatchUpReport?
    private(set) var lastCatchUpAt: Date?
    private(set) var workouts: [ImportedWorkoutState] = []
    private(set) var notice: Notice?
    /// The account's synced activities (imported, uploaded on the web or pulled), as the list shows them.
    private(set) var activities: [SyncItem<ActivityData>] = []
    /// Counts finished activity syncs and imports, so views can reload what the server derives from activities.
    private(set) var activitySyncs = 0
    /// The account's strength workouts, on the same sync store.
    private(set) var strength: WorkoutModel?
    /// The account's nutrition diary, on the same sync store.
    private(set) var nutrition: NutritionModel?
    /// AI meal recognition in the diary, with the account's queue of requests.
    private(set) var recognition: RecognitionCenter?

    /// The account whose store and anchors are open, if any.
    @ObservationIgnored private(set) var accountId: UUID?
    @ObservationIgnored private var boundSessionId: UUID?
    @ObservationIgnored private var importer: HealthKitImporter?
    @ObservationIgnored private var engine: SyncEngine?
    /// The account's cached catalog foods; closed and deleted when the session ends.
    @ObservationIgnored private var foodCache: FoodCache?
    @ObservationIgnored private let healthStore: any HealthKitStoreProtocol
    /// Replaces the API sync transport (tests); nil uses the account session's API client.
    @ObservationIgnored private let syncTransport: (any SyncTransport)?
    /// HealthKit's background delivery of new workouts; nil without it (tests).
    @ObservationIgnored let backgroundSync: HealthKitBackgroundSync?
    /// Drops the Live Activity changes of a previous session's strength model.
    @ObservationIgnored private let liveActivity = LiveActivityGate()
    /// The Watch's side of mirrored strength workouts (task 2.9); set at launch, nil in tests and fixtures.
    @ObservationIgnored var workoutMirror: PhoneWorkoutMirror?

    init(
        healthStore: any HealthKitStoreProtocol = LiveHealthKitStore(),
        syncTransport: (any SyncTransport)? = nil,
        backgroundDelivery: (any HealthKitBackgroundDelivering)? = nil
    ) {
        self.healthStore = healthStore
        self.syncTransport = syncTransport
        self.backgroundSync = backgroundDelivery.map { HealthKitBackgroundSync(delivery: $0) }
        self.authorizationState = healthStore.isAvailable ? .notRequested : .unavailable
    }

    /// Cancels and discards the current session's importer and resets UI state on sign-out or account switch.
    func invalidate() async {
        let oldImporter = importer
        importer = nil
        engine = nil
        accountId = nil
        boundSessionId = nil
        isWorking = false
        lastReport = nil
        lastCatchUpAt = nil
        workouts = []
        activities = []
        strength = nil
        nutrition = nil
        let oldFoodCache = foodCache
        foodCache = nil
        let oldRecognition = recognition
        recognition = nil
        workoutMirror?.reset()
        liveActivity.invalidate()
        notice = nil
        if let oldImporter { await oldImporter.invalidate() }
        await oldFoodCache?.close()
        await oldRecognition?.close()
    }

    /// MainView's load: reads the profile and the consents for the session that is current when it starts, then sets
    /// up health sync for that account. Results that arrive after that session ended or switched accounts are dropped
    /// (`nil`), so one account's store is never opened with a client for another account's session. `loadProfile`
    /// gets that session and must bind its request to it.
    func loadAccount(
        auth: AuthModel,
        consents: ConsentsModel,
        loadProfile: (_ session: UUID) async -> ProfileResult,
        loadConsents: () async -> Void
    ) async -> ProfileResult? {
        let session = auth.sessionId
        // The store of the token's account opens before the profile arrives, so the diary and strength work on a
        // cold launch offline; the profile's id confirms it (or switches) once it loads.
        if accountId == nil, let tokenAccount = auth.accountId {
            await configure(accountId: tokenAccount, session: session, auth: auth, consents: consents)
            guard auth.isSessionActive(session) else { return nil }
        }
        let result = await loadProfile(session)
        guard auth.isSessionActive(session) else { return nil }
        await loadConsents()
        guard auth.isSessionActive(session) else { return nil }
        if case .loaded(let profile, _) = result, let accountId = UUID(uuidString: profile.id) {
            await configure(accountId: accountId, session: session, auth: auth, consents: consents)
            // Configuring suspends (old importer, state refresh): the session may have ended meanwhile.
            guard auth.isSessionActive(session) else { return nil }
        }
        return result
    }

    /// Initializes the sync engine and HealthKit importer of `accountId`, bound to `session`, the session its profile
    /// was loaded with. Does nothing once that session is no longer active.
    func configure(accountId: UUID, session: UUID, auth: AuthModel, consents: ConsentsModel) async {
        guard auth.isSessionActive(session) else {
            await invalidate()
            return
        }
        if self.accountId != accountId || boundSessionId != session {
            await invalidate()
            // Invalidating awaited the old importer: the session may have ended meanwhile.
            guard auth.isSessionActive(session) else { return }
            do {
                importer = try makeImporter(accountId: accountId, session: session, auth: auth, consents: consents)
                self.accountId = accountId
                boundSessionId = session
            } catch {
                notice = .failed
                return
            }
        }
        await refreshState()
    }

    func refreshState() async {
        authorizationState = await healthStore.authorizationState()
        if let engine, let session = boundSessionId {
            let items = (try? await engine.items(ActivityEntity.self)) ?? []
            // The read suspends: drop it if the account was invalidated or switched meanwhile.
            guard boundSessionId == session else { return }
            activities = items
        }
        guard let importer else { return }
        workouts = (try? await importer.importedWorkouts()) ?? []
        lastCatchUpAt = try? await importer.lastCatchUpDate()
    }

    /// Requests OS HealthKit read access only after verifying active GDPR `health_data` consent, then runs catch-up.
    func connect(auth: AuthModel, consents: ConsentsModel, expectedSession: UUID? = nil) async {
        let session = expectedSession ?? auth.sessionId
        guard !isWorking, auth.isSessionActive(session) else { return }
        await consents.load()
        guard auth.isSessionActive(session) else { return }
        guard consents.failure == nil, consents.allowsUse(.health_data) else {
            notice = .consentRequired
            return
        }
        guard healthStore.isAvailable else {
            authorizationState = .unavailable
            notice = .unavailable
            return
        }
        isWorking = true
        notice = nil
        do {
            if let importer, boundSessionId == session {
                authorizationState = try await importer.requestAuthorization()
            } else {
                try await healthStore.requestAuthorization()
                authorizationState = await healthStore.authorizationState()
            }
        } catch HealthKitImportError.consentRequired {
            notice = .consentRequired
            isWorking = false
            return
        } catch HealthKitImportError.sessionEnded {
            isWorking = false
            return
        } catch {
            notice = .failed
            isWorking = false
            return
        }
        isWorking = false
        if auth.isSessionActive(session), authorizationState == .requested {
            await enableBackgroundSyncIfAllowed(auth: auth, consents: consents)
            await catchUp(auth: auth, consents: consents)
        }
    }

    /// Automatic foreground catch-up: refreshes consent from the server before reading or transmitting anything.
    func catchUpIfEligible(auth: AuthModel, consents: ConsentsModel) async {
        await refreshState()
        guard !isWorking, authorizationState == .requested else { return }
        await catchUp(auth: auth, consents: consents)
    }

    /// Explicit catch-up triggered by the user ("Import now"). Returns its report, `nil` when it didn't run.
    @discardableResult
    func catchUp(auth: AuthModel, consents: ConsentsModel) async -> HealthKitCatchUpReport? {
        guard !isWorking, let importer, let session = boundSessionId, auth.isSessionActive(session) else { return nil }
        isWorking = true
        let report = await importer.catchUp()
        isWorking = false
        await apply(report, auth: auth, consents: consents, expectedSession: session)
        return report
    }

    private func makeImporter(
        accountId: UUID,
        session: UUID,
        auth: AuthModel,
        consents: ConsentsModel
    ) throws -> HealthKitImporter {
        let isActive: @Sendable () async -> Bool = { await MainActor.run { auth.isSessionActive(session) } }
        let hasConsent: @Sendable () async -> Bool = {
            await MainActor.run { auth.isSessionActive(session) && consents.allowsUse(.health_data) }
        }
        // Throws when the server's answer is missing, so a failed read blocks the pass without counting as a withdrawal.
        let refreshConsent: @Sendable () async throws -> Bool = {
            guard await MainActor.run(body: { auth.isSessionActive(session) }) else { return false }
            await consents.load()
            return try await MainActor.run {
                guard auth.isSessionActive(session) else { return false }
                guard consents.failure == nil else { throw ConsentUnverified() }
                return consents.allowsUse(.health_data)
            }
        }
        let canPush: @Sendable ([SyncMutation]) async -> Bool = { batch in
            guard await isActive() else { return false }
            return HealthDataSendGate.carriesHealthData(batch) ? await hasConsent() : true
        }
        // Checked again inside the client after the token is acquired, right before each request is sent.
        let client = auth.sessionClient(
            forSession: session,
            admit: HealthDataSendGate.admission(isSessionActive: isActive, hasConsent: hasConsent))
        let container = try SyncEngine.container(account: accountId)
        let engine = try SyncEngine(
            container: container, account: accountId, transport: syncTransport ?? APISyncTransport(client: client),
            canPush: canPush)
        let stateStore = try FileHealthKitImportStateStore(account: accountId)
        let streamTransport = APIActivityStreamTransport(client: client)
        self.engine = engine
        strength = makeStrength(
            engine: engine, search: APIExerciseSearch(client: client), accountId: accountId, session: session,
            auth: auth)
        let foodCache = FoodCache(file: try? FoodCache.file(account: accountId))
        self.foodCache = foodCache
        nutrition = NutritionModel(
            diary: Diary(engine: engine, foods: foodCache), remote: APINutritionSource(client: client),
            sync: { [weak self] in await self?.sync(auth: auth) },
            health: makeHealthNutrition(
                engine: engine, accountId: accountId, session: session, auth: auth, consents: consents))
        if let nutrition {
            recognition = RecognitionCenter(
                nutrition: nutrition,
                queue: RecognitionQueue(directory: try? RecognitionQueue.directory(account: accountId)),
                remote: APIRecognitionSource(client: client))
        }
        return HealthKitImporter(
            healthStore: healthStore,
            syncEngine: engine,
            streamTransport: streamTransport,
            stateStore: stateStore,
            hasHealthDataConsent: hasConsent,
            refreshHealthDataConsent: refreshConsent,
            isSessionActive: isActive
        )
    }

    private func apply(
        _ report: HealthKitCatchUpReport, auth: AuthModel, consents: ConsentsModel, expectedSession: UUID
    ) async {
        guard auth.isSessionActive(expectedSession), boundSessionId == expectedSession else { return }
        lastReport = report
        await refreshState()
        switch report.status {
        case .completed:
            notice = nil
            activitySyncs += 1
            await enableBackgroundSyncIfAllowed(auth: auth, consents: consents)
        case .offline:
            notice = .offline
            await enableBackgroundSyncIfAllowed(auth: auth, consents: consents)
        case .consentRequired:
            notice = .consentRequired
            await disableBackgroundSync()
        case .unavailable:
            notice = .unavailable
        case .signedOut:
            notice = nil
            await disableBackgroundSync()
            auth.sessionRejected(expectedSession)
        case .permissionRequired:
            notice = nil
        case .failed:
            notice = .failed
        }
    }
}

// Syncing with the server, for the activity list and the other screens on the account's store.
extension HealthSyncController {
    /// The activity list's data on load and pull to refresh: a HealthKit catch-up when connected, then a sync with the
    /// server. The sync doesn't depend on HealthKit, so activities uploaded on the web show up on a fresh install too.
    func loadActivities(auth: AuthModel, consents: ConsentsModel) async {
        await catchUpIfEligible(auth: auth, consents: consents)
        await syncActivities(auth: auth)
    }

    /// Sends pending changes and pulls the account's activities from the server.
    func syncActivities(auth: AuthModel) async { await sync(auth: auth) }

    /// Sends pending changes and pulls every synced entity; nil when no sync ran or its session ended meanwhile.
    @discardableResult
    func sync(auth: AuthModel) async -> SyncOutcome? {
        guard let engine, let session = boundSessionId, auth.isSessionActive(session) else { return nil }
        let outcome = await engine.sync()
        guard auth.isSessionActive(session), boundSessionId == session else { return nil }
        await refreshState()
        activitySyncs += 1
        return outcome
    }

    /// Stores a local change, shows it at once and sends it. A change that isn't sent yet stays in the outbox
    /// (`.savedOnDevice`); only a change the store refused is lost (`.failed`).
    private func change(auth: AuthModel, _ write: (SyncEngine) async throws -> Void) async -> ActivityChange {
        guard let engine, let session = boundSessionId, auth.isSessionActive(session) else { return .failed }
        do { try await write(engine) } catch { return .failed }
        await refreshState()
        let outcome = await engine.sync()
        guard auth.isSessionActive(session), boundSessionId == session else { return .savedOnDevice }
        await refreshState()
        activitySyncs += 1
        if outcome == .signedOut { auth.sessionRejected() }
        return outcome == .synced ? .synced : .savedOnDevice
    }
}

extension HealthSyncController {
    /// Explicit re-import of a single workout (e.g. checking for a delayed GPS route).
    func reimport(workoutId: UUID, auth: AuthModel, consents: ConsentsModel) async {
        guard !isWorking, let importer, let session = boundSessionId, auth.isSessionActive(session) else { return }
        isWorking = true
        let report = await importer.reimport(workoutId: workoutId)
        isWorking = false
        await apply(report, auth: auth, consents: consents, expectedSession: session)
    }

    /// The strength screens' model on the account's sync store; exercise search uses the session's client, and its
    /// Health saves stop once `session` ends. A mirrored workout's messages from the Watch go to it.
    private func makeStrength(
        engine: SyncEngine, search: any ExerciseSearching, accountId: UUID, session: UUID, auth: AuthModel
    ) -> WorkoutModel {
        let model = WorkoutModel(
            logger: WorkoutLogger(engine: engine),
            catalog: ExerciseCatalog(
                remote: search, file: try? ExerciseCatalog.file(account: accountId)),
            sync: { [weak self] in await self?.syncActivities(auth: auth) },
            liveActivity: liveActivity.bind(),
            health: PhoneHealthSaver(isActive: { auth.isSessionActive(session) }), mirror: workoutMirror?.bind())
        workoutMirror?.onReceive = { [weak model] message in Task { await model?.receive(message) } }
        workoutMirror?.onConnect = { [weak model] in
            Task {
                await model?.load()
                await model?.mirrorActive()
            }
        }
        return model
    }

    /// Saves the user's edit of an activity on this device, then syncs it (`syncActivities`).
    func updateActivity(id: UUID, _ activity: ActivityData, auth: AuthModel) async -> ActivityChange {
        await change(auth: auth) { try await $0.update(ActivityEntity.self, id: id, activity) }
    }

    /// Deletes an activity on this device (a tombstone, ADR-0004), then syncs the delete.
    func deleteActivity(id: UUID, auth: AuthModel) async -> ActivityChange {
        await change(auth: auth) { try await $0.delete(ActivityEntity.self, id: id) }
    }
}

/// The health-data consent couldn't be read from the server.
private struct ConsentUnverified: Error {}
