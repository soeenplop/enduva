import EnduvaKit
import Foundation
import Observation

/// AI meal recognition in the diary (task 3.8d): starts a recognition from a photo and/or a description, keeps it in
/// the device's queue while offline (`RecognitionQueue`), polls and answers it, and logs the confirmed items through
/// the diary and its outbox.
@MainActor @Observable
final class RecognitionCenter {
    /// Requests not confirmed or discarded yet, oldest first: waiting for a connection, refused, or sent.
    private(set) var requests: [RecognitionRequest] = []

    @ObservationIgnored let nutrition: NutritionModel
    @ObservationIgnored private let queue: RecognitionQueue
    @ObservationIgnored private let remote: any RecognitionRemote

    init(nutrition: NutritionModel, queue: RecognitionQueue, remote: any RecognitionRemote) {
        self.nutrition = nutrition
        self.queue = queue
        self.remote = remote
    }

    func load() async { requests = await queue.all() }

    /// Deletes the queue and its photos: the session ended.
    func close() async {
        await queue.close()
        requests = []
    }

    /// Sends what waits for a connection; runs on appear, on reconnect and in the foreground.
    func sendQueued() async {
        await queue.sendAll(via: remote)
        await load()
    }

    /// Stores the request on the device first, then tries to send it. Nil when it couldn't be stored.
    func start(text: String?, photo: Data?, meal: DiaryMeal, date: String) async -> RecognitionRequest? {
        guard let request = try? await queue.enqueue(text: text, photo: photo, meal: meal, date: date) else {
            return nil
        }
        let sent = await queue.send(request.id, via: remote)
        await load()
        return sent
    }

    func retry(_ id: UUID) async -> RecognitionRequest? {
        await queue.retry(id)
        let sent = await queue.send(id, via: remote)
        await load()
        return sent
    }

    func discard(_ id: UUID) async {
        await queue.remove(id)
        await load()
    }

    func recognition(_ id: String) async throws(RecognitionProblem) -> AiRecognition {
        try await remote.recognition(id)
    }

    func answer(_ id: String, _ answers: [AiRecognitionAnswer]) async throws(RecognitionProblem) -> AiRecognition {
        try await remote.answer(id, answers)
    }

    /// Logs the kept items to `meal` of the request's day, with the full catalog food where it can be read, and
    /// forgets the request. False when nothing could be logged.
    func confirm(
        _ request: RecognitionRequest, _ recognition: AiRecognition, choices: [String: RecognitionChoice],
        meal: DiaryMeal
    ) async -> Bool {
        var entries: [DiaryEntryData] = []
        for item in recognition.items {
            guard let choice = choices[item.id], choice.included else { continue }
            var food: LoggableFood?
            if let match = RecognitionDraft.match(item, choice), let ref = match.ref,
                let source = DiaryFoodSource(rawValue: match.source.rawValue)
            {
                food = await nutrition.food(source: source, ref: ref)
            }
            guard
                let entry = RecognitionDraft.entry(
                    item, choice, food: food, meal: meal, date: request.date, source: recognition.source)
            else { return false }
            entries.append(entry)
        }
        guard await nutrition.logRecognized(entries) else { return false }
        await discard(request.id)
        return true
    }
}
