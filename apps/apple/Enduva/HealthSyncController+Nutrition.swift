import EnduvaKit
import Foundation

extension HealthSyncController {
    /// The diary's Apple Health sync (task 3.7b); nil without Health. It runs only while `session` is active, the
    /// health-data consent is given and Health access was requested with the workout import.
    func makeHealthNutrition(
        engine: SyncEngine, accountId: UUID, session: UUID, auth: AuthModel, consents: ConsentsModel
    ) -> HealthNutritionSync? {
        guard LiveHealthKitStore.isAvailable else { return nil }
        return HealthNutritionSync(
            engine: engine, store: LiveHealthNutritionStore(), file: try? HealthNutritionSync.file(account: accountId),
            isAllowed: healthGate(session: session, auth: auth, consents: consents))
    }

    /// The daily active energy push (#496); nil without Health. Same gate as the diary's Health sync.
    func makeHealthActiveEnergy(
        uploader: any ActiveEnergyUploading, session: UUID, auth: AuthModel, consents: ConsentsModel
    ) -> HealthActiveEnergySync? {
        guard LiveHealthKitStore.isAvailable else { return nil }
        return HealthActiveEnergySync(
            store: LiveHealthNutritionStore(), uploader: uploader,
            isAllowed: healthGate(session: session, auth: auth, consents: consents))
    }

    /// `session` is active, the health-data consent is given and Health access was requested with the workout import.
    private func healthGate(session: UUID, auth: AuthModel, consents: ConsentsModel) -> @Sendable () async -> Bool {
        { [weak self] in
            await MainActor.run {
                auth.isSessionActive(session) && consents.allowsUse(.health_data)
                    && self?.authorizationState == .requested
            }
        }
    }
}
