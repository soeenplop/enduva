import EnduvaKit
import Foundation
import Observation

/// AI meal recognition in the diary (task 3.8d): starts a recognition from a photo and/or a description, keeps it in
/// the device's queue while offline (`RecognitionQueue`), polls and answers it, and logs the confirmed items through
/// the diary and its outbox.
@MainActor @Observable
final class RecognitionCenter {
    enum Start {
        /// Stored; sent, or waiting for a connection.
        case started(RecognitionRequest)
        /// The health-data or AI nutrition consent isn't given: nothing was stored.
        case consentRequired
        case failed
    }

    /// Every stored request not confirmed or discarded yet, oldest first: waiting for a connection, refused, or sent.
    private(set) var queued: [RecognitionRequest] = []
    /// The diary's requests: one for ingredients (#649) belongs to its sheet only and is never listed or logged here.
    var requests: [RecognitionRequest] { queued.filter { !$0.forIngredients } }
    /// The open ingredient recognition sheet's token; requests for ingredients live only while it is open.
    @ObservationIgnored private var ingredientSession: UUID?

    @ObservationIgnored let nutrition: NutritionModel
    @ObservationIgnored private let queue: RecognitionQueue
    @ObservationIgnored private let remote: any RecognitionRemote
    /// Allowed while the session is active and both consents a recognition needs are given (health data, AI
    /// nutrition); withdrawn only once a loaded consent says so.
    @ObservationIgnored private let access: @MainActor () -> RecognitionAccess
    /// Reads the consents again while they are unknown (they failed to load offline), before the queue is sent.
    @ObservationIgnored private let reloadUnknownConsents: @MainActor () async -> Void

    init(
        nutrition: NutritionModel, queue: RecognitionQueue, remote: any RecognitionRemote,
        access: @escaping @MainActor () -> RecognitionAccess,
        reloadUnknownConsents: @escaping @MainActor () async -> Void = {}
    ) {
        self.nutrition = nutrition
        self.queue = queue
        self.remote = remote
        self.access = access
        self.reloadUnknownConsents = reloadUnknownConsents
    }

    private var isAllowed: Bool { access() == .allowed }

    /// Reads the queue. Requests for ingredients of a sheet no longer open (closed while a start was under way, or
    /// left by a quit) are deleted first.
    func load() async {
        await queue.dropIngredients(except: ingredientSession)
        queued = await queue.all()
    }

    /// An ingredient recognition sheet opens (#649): its token for `start`.
    func beginIngredients() -> UUID {
        let session = UUID()
        ingredientSession = session
        return session
    }

    /// The ingredient sheet closed, with its items added or not: its requests are deleted, also one still starting.
    func endIngredients(_ session: UUID) async {
        guard ingredientSession == session else { return }
        ingredientSession = nil
        await load()
    }

    /// Once a consent is known to be withdrawn, requests not sent yet are deleted with their photos; sent ones stay
    /// to review (their photos are gone already). While the consents are unknown (loading, or offline) they wait.
    /// Runs before every send.
    func enforceConsent() async {
        guard access() == .withdrawn else { return }
        await queue.dropUnsent()
        await load()
    }

    /// Deletes the queue and its photos: the session ended.
    func close() async {
        await queue.close()
        queued = []
    }

    /// Sends what waits for a connection; runs on appear, on reconnect, in the foreground and when a consent changes.
    func sendQueued() async {
        if access() == .unknown { await reloadUnknownConsents() }
        await enforceConsent()
        guard isAllowed else { return }
        // Requests for ingredients of a sheet no longer open (closed, or from before a relaunch) are never sent: they
        // go before anything is, whichever path calls this first.
        await queue.dropIngredients(except: ingredientSession)
        await queue.sendAll(via: remote)
        await load()
    }

    /// Stores the request on the device first, then tries to send it. `ingredients` is the token of the ingredient
    /// sheet it is for (#649): once that sheet has closed, the request is deleted instead of kept.
    func start(text: String?, photo: Data?, meal: DiaryMeal, date: String, ingredients: UUID? = nil) async -> Start {
        guard isAllowed else { return .consentRequired }
        if let ingredients, ingredients != ingredientSession { return .failed }
        guard
            let request = try? await queue.enqueue(
                text: text, photo: photo, meal: meal, date: date, ingredientSession: ingredients)
        else {
            return .failed
        }
        let sent = await queue.send(request.id, via: remote)
        if let ingredients, ingredients != ingredientSession {
            await queue.remove(request.id)
            await load()
            return .failed
        }
        await load()
        return sent.map(Start.started) ?? .failed
    }

    func retry(_ id: UUID) async -> RecognitionRequest? {
        await enforceConsent()
        guard isAllowed else { return nil }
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
    /// forgets the request. A recognised dish with kept ingredients is logged as a dish with the share eaten (#612).
    /// False when nothing could be logged.
    func confirm(
        _ request: RecognitionRequest, _ recognition: AiRecognition, choices: [String: RecognitionChoice],
        dishChoices: [String: RecognitionDishChoice], meal: DiaryMeal
    ) async -> Bool {
        let target = RecognitionTarget(meal: meal, date: request.date, source: recognition.source)
        let groups = RecognitionDraft.groups(recognition)
        var entries: [RecognizedEntry] = []
        for item in groups.loose {
            guard let choice = choices[item.id], choice.included else { continue }
            guard let entry = RecognitionDraft.entry(item, choice, food: await food(item, choice), to: target) else {
                return false
            }
            entries.append(RecognizedEntry(itemId: item.id, entry: entry))
        }
        var dishes: [RecognizedDish] = []
        for (dish, items) in groups.dishes {
            let dishChoice = dishChoices[dish.id] ?? RecognitionDraft.defaultChoice(dish)
            var ingredients: [DishIngredient] = []
            for item in items {
                guard let choice = choices[item.id], choice.included else { continue }
                guard let ingredient = RecognitionDraft.ingredient(item, choice, food: await food(item, choice)) else {
                    return false
                }
                ingredients.append(ingredient)
            }
            guard !ingredients.isEmpty else { continue }
            guard dishChoice.isValid else { return false }
            dishes.append(
                RecognizedDish(
                    dishId: dish.id, name: dish.name, fraction: dishChoice.share, recipe: dishChoice.recipe,
                    ingredients: ingredients))
        }
        guard await nutrition.logRecognized(recognition, entries, dishes: dishes, target: target) else { return false }
        await discard(request.id)
        return true
    }

    /// The kept items as the ingredients of a recipe or dish being edited (#649), with the full catalog food where it
    /// can be read; nothing goes to the diary. Nil when none is kept or one is out of the API's bounds.
    func ingredients(_ recognition: AiRecognition, choices: [String: RecognitionChoice]) async -> [DishIngredient]? {
        var ingredients: [DishIngredient] = []
        for (item, choice) in RecognitionDraft.kept(recognition, choices: choices) {
            guard let ingredient = RecognitionDraft.ingredient(item, choice, food: await food(item, choice)) else {
                return nil
            }
            ingredients.append(ingredient)
        }
        return ingredients.isEmpty ? nil : ingredients
    }

    /// The picked catalog match's full food, when it can be read.
    private func food(_ item: AiRecognitionItem, _ choice: RecognitionChoice) async -> LoggableFood? {
        guard let match = RecognitionDraft.match(item, choice), let ref = match.ref,
            let source = DiaryFoodSource(rawValue: match.source.rawValue)
        else { return nil }
        return await nutrition.food(source: source, ref: ref)
    }
}
