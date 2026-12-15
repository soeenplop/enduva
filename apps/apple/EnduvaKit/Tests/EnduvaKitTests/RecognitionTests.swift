import Foundation
import Testing

@testable import EnduvaKit

/// A recognition API that is offline until told otherwise, refuses with a problem when set, and can lose its next
/// answer after it created the recognition. Like the server, it keeps one recognition per client id.
private actor FakeRecognitionRemote: RecognitionRemote {
    var online = false
    var refusal: RecognitionProblem?
    var loseNextAnswer = false
    var expireNextStart = false
    var nextStartGate: APIStub.Gate?
    struct Start: Sendable {
        let id: UUID
        let text: String?
        let photo: Data?
    }

    private(set) var started: [Start] = []
    private(set) var created: Set<UUID> = []

    func connect() { online = true }
    func refuse(_ problem: RecognitionProblem?) { refusal = problem }
    func loseAnswer() { loseNextAnswer = true }
    func expireNext() { expireNextStart = true }
    func pauseNextStart(_ gate: APIStub.Gate) { nextStartGate = gate }

    func start(id: UUID, text: String?, photo: Data?) async throws(RecognitionProblem) -> AiRecognition {
        guard online else { throw .unavailable }
        if let refusal { throw refusal }
        started.append(Start(id: id, text: text, photo: photo))
        if let gate = nextStartGate {
            nextStartGate = nil
            await withCheckedContinuation { continuation in
                gate.hold { continuation.resume() }
            }
        }
        created.insert(id)
        if expireNextStart {
            expireNextStart = false
            throw .expired
        }
        if loseNextAnswer {
            loseNextAnswer = false
            throw .unavailable
        }
        return AiRecognition(
            id: id.uuidString.lowercased(), status: .pending, source: photo == nil ? .ai_text : .ai_photo, items: [],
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
        #expect(sent.recognitionId == request.id.uuidString.lowercased() && sent.problem == nil)
        #expect(await reopened.photo(for: request.id) == nil)
        #expect(await remote.started.first?.photo == photo)
        #expect(await remote.started.first?.text == "Pasta")

        await reopened.remove(request.id)
        #expect(await RecognitionQueue(directory: folder).all().isEmpty)
    }

    @Test func keepsIngredientRequestsApartAndDropsThemWithTheirPhotos() async throws {
        let folder = directory()
        defer { try? FileManager.default.removeItem(at: folder) }
        let queue = RecognitionQueue(directory: folder)
        let diary = try await queue.enqueue(text: "Pasta", photo: nil, meal: .dinner, date: "2026-12-08")
        let photo = Data([0xFF, 0xD8, 0xFF])
        let session = UUID()
        let ingredients = try await queue.enqueue(
            text: nil, photo: photo, meal: .dinner, date: "2026-12-08", ingredientSession: session)
        let open = try await queue.enqueue(
            text: "Chili", photo: nil, meal: .dinner, date: "2026-12-08", ingredientSession: UUID())
        // The flag survives a relaunch; a diary request has none.
        let reopened = RecognitionQueue(directory: folder)
        #expect(await reopened.all().map(\.ingredientSession) == [nil, session, open.ingredientSession])
        #expect(!diary.forIngredients && ingredients.forIngredients)

        // The open sheet's request stays; the others' go with their photos.
        await reopened.dropIngredients(except: open.ingredientSession)
        #expect(await reopened.all().map(\.id) == [diary.id, open.id])
        #expect(await reopened.photo(for: ingredients.id) == nil)
        await reopened.dropIngredients()
        #expect(await RecognitionQueue(directory: folder).all().map(\.id) == [diary.id])
    }

    @Test func readsAQueueStoredBeforeIngredientRequestsAsDiaryRequests() throws {
        let stored = Data(
            #"[{"id":"7F3C9F0E-2D7B-4E2A-9C1A-1B2C3D4E5F60","text":"Pasta","hasPhoto":false,"meal":"dinner","date":"2026-12-08","createdAt":0}]"#
                .utf8)
        let requests = try JSONDecoder().decode([RecognitionRequest].self, from: stored)
        #expect(requests.map(\.forIngredients) == [false])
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

    @Test func aRetryAfterALostAnswerSendsTheSameRecognitionId() async throws {
        let remote = FakeRecognitionRemote()
        await remote.connect()
        await remote.loseAnswer()
        let queue = RecognitionQueue(directory: nil)
        let request = try await queue.enqueue(text: "Soup", photo: nil, meal: .lunch, date: "2026-12-08")
        // The server made it, but the answer was lost: still unsent here.
        #expect(await queue.send(request.id, via: remote)?.isSent == false)
        #expect(await queue.send(request.id, via: remote)?.isSent == true)
        #expect(await remote.started.map(\.id) == [request.id, request.id])
        #expect(await remote.created == [request.id])
    }

    /// #479: reconnecting after the submission deadline fails that attempt on the server; the photo stays on the device
    /// and a retry creates a new recognition with it.
    @Test func anExpiredAttemptKeepsThePhotoAndRetriesUnderANewId() async throws {
        let folder = directory()
        defer { try? FileManager.default.removeItem(at: folder) }
        let remote = FakeRecognitionRemote()
        await remote.connect()
        await remote.expireNext()
        let queue = RecognitionQueue(directory: folder)
        let photo = Data([0xFF, 0xD8, 0xFF])
        let request = try await queue.enqueue(text: nil, photo: photo, meal: .lunch, date: "2026-12-08")

        let expired = try #require(await queue.send(request.id, via: remote))
        #expect(!expired.isSent && expired.problem == .expired)
        let attempt = try #require(expired.attemptId)
        #expect(attempt != request.id)
        // A relaunch keeps the request, its new attempt id and the photo; a drain waits for the user's retry.
        let reopened = RecognitionQueue(directory: folder)
        #expect(await reopened.request(request.id)?.attemptId == attempt)
        #expect(await reopened.photo(for: request.id) == photo)
        await reopened.sendAll(via: remote)
        #expect(await remote.started.count == 1)

        await reopened.retry(request.id)
        let sent = try #require(await reopened.send(request.id, via: remote))
        #expect(sent.recognitionId == attempt.uuidString.lowercased() && sent.problem == nil)
        #expect(await remote.started.map(\.id) == [request.id, attempt])
        #expect(await remote.started.last?.photo == photo)
        #expect(await reopened.photo(for: request.id) == nil)
    }

    @Test func sendsOneAtATimeInTheOrderAsked() async throws {
        let remote = FakeRecognitionRemote()
        await remote.connect()
        let queue = RecognitionQueue(directory: nil)
        var ids: [UUID] = []
        for text in ["a", "b", "c"] {
            ids.append(try await queue.enqueue(text: text, photo: nil, meal: .lunch, date: "2026-12-08").id)
        }
        async let drain: Void = queue.sendAll(via: remote)
        async let again: Void = queue.sendAll(via: remote)
        _ = await (drain, again)
        #expect(await remote.started.map(\.id) == ids)
    }

    @Test func dropsUnsentRequestsWithTheirPhotos() async throws {
        let folder = directory()
        defer { try? FileManager.default.removeItem(at: folder) }
        let remote = FakeRecognitionRemote()
        let queue = RecognitionQueue(directory: folder)
        let unsent = try await queue.enqueue(text: nil, photo: Data([1]), meal: .snack, date: "2026-12-08")
        let sent = try await queue.enqueue(text: "Soup", photo: nil, meal: .lunch, date: "2026-12-08")
        await remote.connect()
        await queue.send(sent.id, via: remote)
        await queue.dropUnsent()
        #expect(await queue.all().map(\.id) == [sent.id])
        #expect(await queue.photo(for: unsent.id) == nil)
    }

    @Test func aNewSendJoinsBehindAnInFlightDrain() async throws {
        let remote = FakeRecognitionRemote()
        await remote.connect()
        let gate = APIStub.Gate()
        await remote.pauseNextStart(gate)
        let queue = RecognitionQueue(directory: nil)
        let first = try await queue.enqueue(text: "First", photo: nil, meal: .lunch, date: "2026-12-08")
        let second = try await queue.enqueue(text: "Second", photo: nil, meal: .lunch, date: "2026-12-08")
        let drain = Task { await queue.sendAll(via: remote) }
        defer { gate.release() }
        try #require(await gate.arrived())
        let third = try await queue.enqueue(text: "Third", photo: nil, meal: .lunch, date: "2026-12-08")
        let send = await queue.scheduleSend(third.id, via: remote)
        gate.release()
        await drain.value
        await send?.value
        #expect(await remote.started.map(\.id) == [first.id, second.id, third.id])
    }

    @Test(arguments: [false, true])
    func failedDiscardSaveInvalidatesThePersistedQueue(withdrawConsent: Bool) async throws {
        let folder = directory()
        defer { try? FileManager.default.removeItem(at: folder) }
        let queue = RecognitionQueue(directory: folder) { data, url in
            if try JSONDecoder().decode([RecognitionRequest].self, from: data).isEmpty {
                throw CocoaError(.fileWriteOutOfSpace)
            }
            try data.write(to: url, options: .atomic)
        }
        let request = try await queue.enqueue(text: "Soup", photo: nil, meal: .lunch, date: "2026-12-08")
        #expect(await RecognitionQueue(directory: folder).all().map(\.id) == [request.id])
        if withdrawConsent {
            await queue.dropUnsent()
        } else {
            await queue.remove(request.id)
        }
        #expect(await RecognitionQueue(directory: folder).all().isEmpty)
    }

    @Test func aFailedSaveLeavesNoPhotoBehind() async throws {
        let folder = directory()
        defer { try? FileManager.default.removeItem(at: folder) }
        // queue.json as a folder: the photo can be written, the index can't.
        try FileManager.default.createDirectory(
            at: folder.appending(path: "queue.json"), withIntermediateDirectories: true)
        let queue = RecognitionQueue(directory: folder)
        await #expect(throws: (any Error).self) {
            try await queue.enqueue(text: nil, photo: Data([1]), meal: .snack, date: "2026-12-08")
        }
        #expect(await queue.all().isEmpty)
        let files = try FileManager.default.contentsOfDirectory(atPath: folder.path())
        #expect(files == ["queue.json"])
    }

    @Test func openingDeletesOrphanPhotosAndMarksRequestsWithoutOne() async throws {
        let folder = directory()
        defer { try? FileManager.default.removeItem(at: folder) }
        let queue = RecognitionQueue(directory: folder)
        let kept = try await queue.enqueue(text: nil, photo: Data([1]), meal: .snack, date: "2026-12-08")
        let lost = try await queue.enqueue(text: nil, photo: Data([2]), meal: .snack, date: "2026-12-08")
        // A crash between writing a photo and its entry, and a photo lost from under its entry.
        let orphan = folder.appending(path: "\(UUID().uuidString.lowercased()).jpg")
        try Data([3]).write(to: orphan)
        try FileManager.default.removeItem(at: folder.appending(path: "\(lost.id.uuidString.lowercased()).jpg"))

        let reopened = RecognitionQueue(directory: folder)
        #expect(!FileManager.default.fileExists(atPath: orphan.path()))
        #expect(await reopened.photo(for: kept.id) == Data([1]))
        #expect(await reopened.request(kept.id)?.problem == nil)
        #expect(await reopened.request(lost.id)?.problem == .notFound)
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
                pasta, .init(pick: .match(1), grams: 200), food: nil,
                to: .init(meal: .dinner, date: "2026-12-08", source: .ai_photo)))
        #expect(entry.foodSource == .off && entry.foodRef == "123" && entry.amount == 200)
        #expect(entry.nutrients.energyKcal == 280)
        #expect(entry.source == .ai_photo)
    }

    @Test func logsTheEstimateScaledToTheAmount() throws {
        let entry = try #require(
            RecognitionDraft.entry(
                pasta, .init(pick: .estimate, grams: 175), food: nil,
                to: .init(meal: .dinner, date: "2026-12-08", source: .ai_text)))
        #expect(entry.foodSource == nil && entry.name == "Spaghetti" && entry.amount == 175)
        #expect(entry.nutrients.energyKcal == 280 && entry.nutrients.protein == 10)
        #expect(entry.source == .ai_text)
        #expect(RecognitionDraft.kcal(salad, .init(pick: .estimate, grams: 250)) == 100)
    }

    @Test func leavesOutExcludedOrOutOfBoundsItems() {
        func entry(_ choice: RecognitionChoice) -> DiaryEntryData? {
            RecognitionDraft.entry(
                salad, choice, food: nil, to: .init(meal: .lunch, date: "2026-12-08", source: .ai_text))
        }
        #expect(entry(RecognitionChoice(pick: .estimate, grams: 100, included: false)) == nil)
        #expect(entry(RecognitionChoice(pick: .estimate, grams: 20_000)) == nil)
    }
}

/// Confirming a recognition twice, or after a partial write, logs each item once.
@Suite struct RecognizedEntryTests {
    let entry = DiaryEntryData(
        date: "2026-12-08", meal: .dinner, name: "Salad", amount: 100, amountUnit: .g,
        nutrients: DiaryNutrients(energyKcal: 40), source: .ai_text)

    @Test func entryIdsMatchTheWebs() throws {
        let account = try #require(UUID(uuidString: "00000000-0000-4000-8000-000000000001"))
        // apps/web/src/nutrition/entry-ids.server.ts: uuidV5('<user>:r1:refined:3', NAMESPACE).
        #expect(
            Diary.recognizedEntryId(account: account, recognitionId: "r1", refined: true, itemId: "3")
                == UUID(uuidString: "c6295819-a4b6-586f-af2d-55fc59e23508"))
        #expect(
            Diary.recognizedEntryId(account: account, recognitionId: "r1", refined: false, itemId: "3")
                != Diary.recognizedEntryId(account: account, recognitionId: "r1", refined: true, itemId: "3"))
    }

    @Test func confirmingAgainAfterAPartialWriteLogsEachItemOnce() async throws {
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: UUID(), transport: FakeSyncServer())
        let diary = Diary(engine: engine)
        let items = ["1", "2", "3"].map { RecognizedEntry(itemId: $0, entry: entry) }
        // The first try wrote only the first item before it stopped.
        try await diary.logRecognized(recognitionId: "r1", refined: false, Array(items.prefix(1)))
        try await diary.logRecognized(recognitionId: "r1", refined: false, items)
        try await diary.logRecognized(recognitionId: "r1", refined: false, items)
        #expect(try await diary.day("2026-12-08").entries.count == 3)
        #expect(try await diary.pendingCount() == 3)
    }
}
