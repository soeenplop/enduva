import EnduvaAPIClient
import EnduvaKit
import Foundation
import WidgetKit

/// The account's diary objects, made together on its sync engine.
struct AccountDiary {
    let foodCache: FoodCache
    let nutrition: NutritionModel
    let recognition: RecognitionCenter
}

extension HealthSyncController {
    /// The nutrition widgets' snapshot (task 3.10): bound to the account whose diary is open, cleared on sign-out.
    static let appNutritionWidget = NutritionWidgetPublisher(store: .shared) {
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// The account's diary on `engine`: its food cache, the nutrition model and AI meal recognition. Recognition needs
    /// the session and both consents (health data, AI nutrition); they are checked before each send and right before
    /// a photo upload, which bypasses the client's send gate.
    func makeDiary(
        engine: SyncEngine, client: Client, session: UUID, auth: AuthModel, consents: ConsentsModel
    ) -> AccountDiary {
        let accountId = engine.account
        let foodCache = FoodCache(file: try? FoodCache.file(account: accountId))
        nutritionWidget.bind(account: accountId)
        let nutrition = NutritionModel(
            diary: Diary(engine: engine, foods: foodCache), remote: APINutritionSource(client: client),
            sync: { [weak self] in await self?.sync(auth: auth) },
            health: makeHealthNutrition(
                engine: engine, accountId: accountId, session: session, auth: auth, consents: consents),
            activeEnergy: makeHealthActiveEnergy(
                uploader: APIActiveEnergyUploader(client: client), session: session, auth: auth, consents: consents),
            widget: nutritionWidget)
        let access: @MainActor () -> RecognitionAccess = {
            consents.recognitionAccess(sessionActive: auth.isSessionActive(session))
        }
        let recognition = RecognitionCenter(
            nutrition: nutrition,
            queue: RecognitionQueue(directory: try? RecognitionQueue.directory(account: accountId)),
            remote: APIRecognitionSource(client: client, admitUpload: { await MainActor.run { access() == .allowed } }),
            access: access,
            reloadUnknownConsents: {
                await consents.reloadedRecognitionAccess(sessionActive: { auth.isSessionActive(session) })
            })
        return AccountDiary(foodCache: foodCache, nutrition: nutrition, recognition: recognition)
    }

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
