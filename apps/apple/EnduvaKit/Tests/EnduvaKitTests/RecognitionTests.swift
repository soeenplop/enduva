import Foundation
import Testing

@testable import EnduvaKit

/// A recognition API that is offline until told otherwise, and refuses with a problem when set.
private actor FakeRecognitionRemote: RecognitionRemote {
    var online = false
    var refusal: RecognitionProblem?
    private(set) var started: [(text: String?, photo: Data?)] = []

    func connect() { online = true }
    func refuse(_ problem: RecognitionProblem?) { refusal = problem }

    func start(text: String?, photo: Data?) async throws(RecognitionProblem) -> AiRecognition {
        guard online else { throw .unavailable }
        if let refusal { throw refusal }
        started.append((text, photo))
        return AiRecognition(
            id: "r\(started.count)", status: .pending, source: photo == nil ? .ai_text : .ai_photo, items: [],
            questions: [], answers: [], refined: false, answerable: false, createdAt: .now)
    }

    func recognition(_: String) async throws(RecognitionProblem) -> AiRecognition { throw .notFound }
    func answer(_: String, _: [AiRecognitionAnswer]) async throws(RecognitionProblem) -> AiRecognition {
        throw .notFound
    }
}

/// The offline queue of recognition requests (task 3.8d).
@Suite struct RecognitionQueueTests {
    private func directory() -> URL {
        FileManager.default.temporaryDirectory.appending(path: "recognition-\(UUID().uuidString)")
    }

    @Test func keepsAnOfflineRequestWithItsPhotoAndDeletesThePhotoOnceSent() async throws {
        let folder = directory()
        defer { try? FileManager.default.removeItem(at: folder) }
        let remote = FakeRecognitionRemote()
        let queue = RecognitionQueue(directory: folder)
        let photo = Data([0xFF, 0xD8, 0xFF])
        let request = try await queue.enqueue(text: "Pasta", photo: photo, meal: .dinner, date: "2026-12-08")

        await queue.sendAll(via: remote)
        #expect(await queue.request(request.id)?.isSent == false)
        // A relaunch reads the queue and the photo back.
        let reopened = RecognitionQueue(directory: folder)
        #expect(await reopened.all().map(\.id) == [request.id])
        #expect(await reopened.photo(for: request.id) == photo)

        await remote.connect()
        await reopened.sendAll(via: remote)
        let sent = try #require(await reopened.request(request.id))
        #expect(sent.recognitionId == "r1" && sent.problem == nil)
        #expect(await reopened.photo(for: request.id) == nil)
        #expect(await remote.started.first?.photo == photo)
        #expect(await remote.started.first?.text == "Pasta")

        await reopened.remove(request.id)
        #expect(await RecognitionQueue(directory: folder).all().isEmpty)
    }

    @Test func aRefusedRequestWaitsForARetry() async throws {
        let remote = FakeRecognitionRemote()
        await remote.connect()
        await remote.refuse(.aiConsentRequired)
        let queue = RecognitionQueue(directory: nil)
        let request = try await queue.enqueue(text: "Soup", photo: nil, meal: .lunch, date: "2026-12-08")
        #expect(await queue.send(request.id, via: remote)?.problem == .aiConsentRequired)

        await remote.refuse(nil)
        await queue.sendAll(via: remote)
        #expect(await queue.request(request.id)?.isSent == false)
        await queue.retry(request.id)
        #expect(await queue.send(request.id, via: remote)?.isSent == true)
    }

    @Test func closingDeletesTheFolder() async throws {
        let folder = directory()
        let queue = RecognitionQueue(directory: folder)
        _ = try await queue.enqueue(text: nil, photo: Data([1]), meal: .snack, date: "2026-12-08")
        #expect(FileManager.default.fileExists(atPath: folder.path()))
        await queue.close()
        #expect(!FileManager.default.fileExists(atPath: folder.path()))
    }

    @Test func recognitionRequestsCarryHealthData() {
        #expect(HealthDataSendGate.carriesHealthData(operationID: "createAiRecognition", batch: nil))
        #expect(HealthDataSendGate.carriesHealthData(operationID: "answerAiRecognition", batch: nil))
        #expect(!HealthDataSendGate.carriesHealthData(operationID: "getAiRecognition", batch: nil))
    }
}

/// Recognised items as diary entries.
@Suite struct RecognitionDraftTests {
    let pasta = AiRecognitionItem(
        id: "1", name: "Spaghetti", searchTerm: "Teigwaren", grams: 350, confidence: .medium,
        nutrients: .init(energyKcal: 560, protein: 20),
        matches: [
            .init(source: .bls, ref: "E100", name: "Spaghetti, cooked", basis: .g, energyKcal: 150, protein: 5),
            .init(source: .off, ref: "123", name: "Pasta", brand: "Brand", basis: .g, energyKcal: 140),
        ])
    let salad = AiRecognitionItem(
        id: "2", name: "Salad", searchTerm: "Salat", grams: 100, confidence: .low, nutrients: .init(energyKcal: 40),
        matches: [.init(source: .ai_estimate, name: "Salad", basis: .g, energyKcal: 40)])

    @Test func defaultsToTheBestMatchElseTheEstimate() {
        #expect(RecognitionDraft.defaultChoice(pasta) == .init(pick: .match(0), grams: 350))
        #expect(RecognitionDraft.defaultChoice(salad) == .init(pick: .estimate, grams: 100))
        #expect(RecognitionDraft.catalogMatches(salad).isEmpty)
    }

    @Test func logsACatalogMatchLikeACatalogFood() throws {
        let entry = try #require(
            RecognitionDraft.entry(
                pasta, .init(pick: .match(1), grams: 200), food: nil, meal: .dinner, date: "2026-12-08",
                source: .ai_photo))
        #expect(entry.foodSource == .off && entry.foodRef == "123" && entry.amount == 200)
        #expect(entry.nutrients.energyKcal == 280)
        #expect(entry.source == .ai_photo)
    }

    @Test func logsTheEstimateScaledToTheAmount() throws {
        let entry = try #require(
            RecognitionDraft.entry(
                pasta, .init(pick: .estimate, grams: 175), food: nil, meal: .dinner, date: "2026-12-08",
                source: .ai_text))
        #expect(entry.foodSource == nil && entry.name == "Spaghetti" && entry.amount == 175)
        #expect(entry.nutrients.energyKcal == 280 && entry.nutrients.protein == 10)
        #expect(entry.source == .ai_text)
        #expect(RecognitionDraft.kcal(salad, .init(pick: .estimate, grams: 250)) == 100)
    }

    @Test func leavesOutExcludedOrOutOfBoundsItems() {
        func entry(_ choice: RecognitionChoice) -> DiaryEntryData? {
            RecognitionDraft.entry(salad, choice, food: nil, meal: .lunch, date: "2026-12-08", source: .ai_text)
        }
        #expect(entry(RecognitionChoice(pick: .estimate, grams: 100, included: false)) == nil)
        #expect(entry(RecognitionChoice(pick: .estimate, grams: 20_000)) == nil)
    }
}
