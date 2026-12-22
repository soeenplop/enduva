import EnduvaKit
import Foundation
import Testing

@testable import Enduva

/// What `NutritionModel` writes for the widgets (task 3.10, #668): today from the store, not a half-loaded screen,
/// and the targets cleared by an answer without one but kept while they can't be read.
@MainActor struct NutritionWidgetPublishTests {
    let server = NutritionFixtures.Server()
    let store = NutritionWidgetStore(
        file: FileManager.default.temporaryDirectory.appending(path: "widget-\(UUID()).json"))

    private func makeModel() throws -> (NutritionModel, Diary) {
        let engine = try SyncEngine(container: SyncEngine.inMemoryContainer(), account: UUID(), transport: server)
        let diary = Diary(engine: engine)
        let widget = NutritionWidgetPublisher(store: store) {}
        widget.bind(account: diary.account)
        return (NutritionModel(diary: diary, remote: server, sync: { nil }, widget: widget), diary)
    }

    /// A cold launch backgrounded before the diary screen loaded still writes the day the device has.
    @Test func publishesTheStoredDayBeforeTheDiaryLoaded() async throws {
        let (model, diary) = try makeModel()
        try await diary.quickAdd(
            name: "Lunch", nutrients: DiaryNutrients(energyKcal: 650, protein: 30), meal: .lunch, date: diary.today)
        await model.publishWidget()
        #expect(store.read()?.kcal == 650 && store.read()?.proteinG == 30)
    }

    @Test func clearsTheTargetsOnAnAnswerWithoutOneAndKeepsThemWhileOffline() async throws {
        let (model, diary) = try makeModel()
        let targets = NutritionWidgetSnapshot.Targets(kcal: 2_400, proteinG: 140, carbsG: 280, fatG: 80)
        let stored = NutritionWidgetSnapshot(
            account: diary.account, date: diary.today, kcal: 0, proteinG: 0, carbsG: 0, fatG: 0, waterMl: 0,
            targets: targets)
        try store.write(stored)
        // Offline: the read fails, so the day's targets stay.
        await model.loadTargets()
        await model.publishWidget()
        #expect(store.read()?.targets == targets)
        // Online, the server answers without a target (no weight yet): the widget stops showing the old one.
        await server.connect()
        await model.loadTargets()
        #expect(store.read()?.targets == nil)
    }
}
