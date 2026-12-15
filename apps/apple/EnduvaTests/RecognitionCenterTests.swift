import EnduvaKit
import Foundation
import Testing

@testable import Enduva

/// Recognitions for the ingredients of a recipe or dish (#649) never reach the diary's queue: not while their sheet is
/// open, not after it closed, also during a start, and not after a relaunch.
@MainActor struct RecognitionCenterTests {
    let harness = NutritionFixtures.Harness()
    let queue = RecognitionQueue(directory: nil)

    private func center() -> RecognitionCenter {
        RecognitionCenter(
            nutrition: harness.model, queue: queue, remote: RecognitionFixtures.MockAI(server: harness.server),
            access: { .allowed })
    }

    @Test func listsIngredientRequestsOnlyInTheirSheetAndDeletesThemWhenItCloses() async throws {
        let center = center()
        _ = await center.start(text: "Pasta", photo: nil, meal: .dinner, date: "2026-12-08")
        let session = center.beginIngredients()
        guard
            case .started(let request) = await center.start(
                text: "Chili", photo: nil, meal: .dinner, date: "2026-12-08", ingredients: session)
        else {
            Issue.record("The ingredient recognition didn't start")
            return
        }
        #expect(request.forIngredients)
        #expect(center.requests.map(\.text) == ["Pasta"])
        #expect(center.queued.map(\.id).contains(request.id))

        await center.endIngredients(session)
        #expect(center.queued.map(\.text) == ["Pasta"])
        #expect(await queue.all().map(\.text) == ["Pasta"])
    }

    @Test func aStartFinishingAfterItsSheetClosedLeavesNothingBehind() async {
        let center = center()
        let session = center.beginIngredients()
        let start = Task {
            await center.start(text: "Chili", photo: nil, meal: .dinner, date: "2026-12-08", ingredients: session)
        }
        await center.endIngredients(session)
        _ = await start.value
        #expect(center.queued.isEmpty)
        #expect(await queue.all().isEmpty)

        // A start for a closed sheet stores nothing.
        let late = await center.start(
            text: "Chili", photo: nil, meal: .dinner, date: "2026-12-08", ingredients: session)
        if case .started = late { Issue.record("A closed sheet's recognition started") }
        #expect(await queue.all().isEmpty)
    }

    @Test func neverSendsAnIngredientRequestLeftFromAnEarlierRun() async throws {
        // An earlier run's ingredient request waits for a connection; a consent change sends the queue before the
        // diary has loaded it.
        let left = try await queue.enqueue(
            text: "Chili", photo: nil, meal: .dinner, date: "2026-12-08", ingredientSession: UUID())
        let diary = try await queue.enqueue(text: "Pasta", photo: nil, meal: .dinner, date: "2026-12-08")
        let center = center()
        // A sheet opened meanwhile doesn't adopt it either.
        _ = center.beginIngredients()
        await harness.server.connect()
        await center.sendQueued()
        #expect(await queue.request(left.id) == nil)
        #expect(await queue.request(diary.id)?.isSent == true)
    }

    @Test func dropsIngredientRequestsLeftFromAnEarlierRun() async throws {
        _ = try await queue.enqueue(
            text: "Chili", photo: nil, meal: .dinner, date: "2026-12-08", ingredientSession: UUID())
        let diary = try await queue.enqueue(text: "Pasta", photo: nil, meal: .dinner, date: "2026-12-08")
        let center = center()
        await center.load()
        #expect(center.queued.map(\.id) == [diary.id])
        #expect(await queue.all().map(\.id) == [diary.id])
    }
}
