import EnduvaKit
import Foundation
import Observation

/// App-level coordinator owning the signed-in user's `SyncEngine` and `HealthKitImporter`, driving foreground
/// catch-up and surfacing permission/import status to SwiftUI views.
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
    @ObservationIgnored private var importer: HealthKitImporter?
    @ObservationIgnored private let healthStore: any HealthKitStoreProtocol

    init(healthStore: any HealthKitStoreProtocol = LiveHealthKitStore()) {
        self.healthStore = healthStore
        self.authorizationState = healthStore.isAvailable ? .notRequested : .unavailable
    }

    /// Initializes the account-scoped sync engine and HealthKit importer once the signed-in profile is known.
    func configure(accountId: UUID, auth: AuthModel, consents: ConsentsModel) async {
        if self.accountId != accountId {
            do {
                let container = try SyncEngine.container(account: accountId)
                let client = auth.client()
                let engine = try SyncEngine(
                    container: container, account: accountId, transport: APISyncTransport(client: client))
                let stateStore = try FileHealthKitImportStateStore(account: accountId)
                let streamTransport = APIActivityStreamTransport(client: client)
                self.importer = HealthKitImporter(
                    healthStore: healthStore,
                    syncEngine: engine,
                    streamTransport: streamTransport,
                    stateStore: stateStore,
                    hasHealthDataConsent: { await MainActor.run { consents.isGranted(.health_data) } }
                )
                self.accountId = accountId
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

    /// Requests OS HealthKit read access (only after GDPR `health_data` consent is granted) and runs an initial import.
    func connect(auth: AuthModel, consents: ConsentsModel) async {
        guard !isWorking else { return }
        guard consents.isGranted(.health_data) else {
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
            if let importer {
                authorizationState = try await importer.requestAuthorization()
            } else {
                try await healthStore.requestAuthorization()
                authorizationState = await healthStore.authorizationState()
            }
        } catch HealthKitImportError.consentRequired {
            notice = .consentRequired
            isWorking = false
            return
        } catch {
            notice = .failed
            isWorking = false
            return
        }
        isWorking = false
        if authorizationState == .requested {
            await catchUp(auth: auth, consents: consents)
        }
    }

    /// Automatic foreground catch-up: runs only when GDPR consent is active and HealthKit permission was requested.
    func catchUpIfEligible(auth: AuthModel, consents: ConsentsModel) async {
        await refreshState()
        guard !isWorking, consents.isGranted(.health_data), authorizationState == .requested else { return }
        await catchUp(auth: auth, consents: consents)
    }

    /// Explicit catch-up triggered by the user ("Import now").
    func catchUp(auth: AuthModel, consents: ConsentsModel) async {
        guard !isWorking, let importer else { return }
        guard consents.isGranted(.health_data) else {
            notice = .consentRequired
            return
        }
        isWorking = true
        let report = await importer.catchUp()
        isWorking = false
        await apply(report, auth: auth)
    }

    /// Explicit re-import of a single workout (e.g. checking for a delayed GPS route).
    func reimport(workoutId: UUID, auth: AuthModel, consents: ConsentsModel) async {
        guard !isWorking, let importer else { return }
        guard consents.isGranted(.health_data) else {
            notice = .consentRequired
            return
        }
        isWorking = true
        let report = await importer.reimport(workoutId: workoutId)
        isWorking = false
        await apply(report, auth: auth)
    }

    private func apply(_ report: HealthKitCatchUpReport, auth: AuthModel) async {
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
