import EnduvaKit
import Foundation
import Observation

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

    @ObservationIgnored private var accountId: UUID?
    @ObservationIgnored private var boundSessionId: UUID?
    @ObservationIgnored private var importer: HealthKitImporter?
    @ObservationIgnored private let healthStore: any HealthKitStoreProtocol

    init(healthStore: any HealthKitStoreProtocol = LiveHealthKitStore()) {
        self.healthStore = healthStore
        self.authorizationState = healthStore.isAvailable ? .notRequested : .unavailable
    }

    /// Cancels and discards the current session's importer and resets UI state on sign-out or account switch.
    func invalidate() async {
        let oldImporter = importer
        importer = nil
        accountId = nil
        boundSessionId = nil
        isWorking = false
        lastReport = nil
        lastCatchUpAt = nil
        workouts = []
        notice = nil
        if let oldImporter { await oldImporter.invalidate() }
    }

    /// Initializes the account- and session-scoped sync engine and HealthKit importer once the signed-in profile loads.
    func configure(accountId: UUID, auth: AuthModel, consents: ConsentsModel) async {
        let session = auth.sessionId
        guard auth.isSessionActive(session) else {
            await invalidate()
            return
        }
        if self.accountId != accountId || boundSessionId != session {
            await invalidate()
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
        guard let importer else { return }
        workouts = (try? await importer.importedWorkouts()) ?? []
        lastCatchUpAt = try? await importer.lastCatchUpDate()
    }

    /// Requests OS HealthKit read access only after verifying active GDPR `health_data` consent, then runs catch-up.
    func connect(auth: AuthModel, consents: ConsentsModel) async {
        guard !isWorking else { return }
        let session = auth.sessionId
        await consents.load()
        guard auth.isSessionActive(session) else { return }
        guard consents.failure == nil, consents.isKnown(.health_data), consents.isGranted(.health_data) else {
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
            await catchUp(auth: auth, consents: consents)
        }
    }

    /// Automatic foreground catch-up: refreshes consent from the server before reading or transmitting anything.
    func catchUpIfEligible(auth: AuthModel, consents: ConsentsModel) async {
        await refreshState()
        guard !isWorking, authorizationState == .requested else { return }
        await catchUp(auth: auth, consents: consents)
    }

    /// Explicit catch-up triggered by the user ("Import now").
    func catchUp(auth: AuthModel, consents: ConsentsModel) async {
        guard !isWorking, let importer, let session = boundSessionId, auth.isSessionActive(session) else { return }
        isWorking = true
        let report = await importer.catchUp()
        isWorking = false
        await apply(report, auth: auth, expectedSession: session)
    }

    /// Explicit re-import of a single workout (e.g. checking for a delayed GPS route).
    func reimport(workoutId: UUID, auth: AuthModel, consents: ConsentsModel) async {
        guard !isWorking, let importer, let session = boundSessionId, auth.isSessionActive(session) else { return }
        isWorking = true
        let report = await importer.reimport(workoutId: workoutId)
        isWorking = false
        await apply(report, auth: auth, expectedSession: session)
    }

    private func makeImporter(
        accountId: UUID,
        session: UUID,
        auth: AuthModel,
        consents: ConsentsModel
    ) throws -> HealthKitImporter {
        let client = auth.sessionClient(forSession: session)
        let isActive: @Sendable () async -> Bool = { await MainActor.run { auth.isSessionActive(session) } }
        let hasConsent: @Sendable () async -> Bool = {
            await MainActor.run {
                auth.isSessionActive(session) && consents.isKnown(.health_data) && consents.isGranted(.health_data)
            }
        }
        let refreshConsent: @Sendable () async -> Bool = {
            let active = await MainActor.run { auth.isSessionActive(session) }
            guard active else { return false }
            await consents.load()
            return await MainActor.run {
                auth.isSessionActive(session) && consents.failure == nil && consents.isKnown(.health_data)
                    && consents.isGranted(.health_data)
            }
        }
        let canPush: @Sendable ([SyncMutation]) async -> Bool = { batch in
            guard await isActive() else { return false }
            let needsHealthConsent = batch.contains { $0.entity == ActivityEntity.key && $0.op != .delete }
            return needsHealthConsent ? await hasConsent() : true
        }
        let container = try SyncEngine.container(account: accountId)
        let engine = try SyncEngine(
            container: container, account: accountId, transport: APISyncTransport(client: client), canPush: canPush)
        let stateStore = try FileHealthKitImportStateStore(account: accountId)
        let streamTransport = APIActivityStreamTransport(client: client)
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

    private func apply(_ report: HealthKitCatchUpReport, auth: AuthModel, expectedSession: UUID) async {
        guard auth.isSessionActive(expectedSession), boundSessionId == expectedSession else { return }
        lastReport = report
        await refreshState()
        switch report.status {
        case .completed:
            notice = nil
        case .offline:
            notice = .offline
        case .consentRequired:
            notice = .consentRequired
        case .unavailable:
            notice = .unavailable
        case .signedOut:
            notice = nil
            auth.sessionRejected()
        case .permissionRequired:
            notice = nil
        case .failed:
            notice = .failed
        }
    }
}
