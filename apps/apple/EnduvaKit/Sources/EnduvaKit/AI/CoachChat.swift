import EnduvaAPIClient
import Foundation

/// One message of the chat.
public struct CoachMessage: Equatable, Sendable, Identifiable {
    public enum Role: Equatable, Sendable {
        case user
        case assistant
    }

    public var id: UUID
    public var role: Role
    /// Plain text; may be empty for a reply that only has cards.
    public var text: String
    /// The changes the coach made in this turn, of the kinds this build knows.
    public var cards: [CoachCard]
    public var createdAt: Date

    public init(id: UUID, role: Role, text: String, cards: [CoachCard] = [], createdAt: Date) {
        self.id = id
        self.role = role
        self.text = text
        self.cards = cards
        self.createdAt = createdAt
    }
}

/// Whether a message can be sent.
public enum CoachAvailability: Equatable, Sendable {
    case available
    /// AI is switched off on the server.
    case notConfigured
    /// The AI training/coach consent isn't given.
    case consentRequired
}

/// The chat: whether a message can be sent, whether the coach may use the diary, and the messages, oldest first.
public struct CoachThread: Equatable, Sendable {
    public var availability: CoachAvailability
    /// Whether the coach may read and change the diary, recipes and dishes (the AI nutrition consent).
    public var nutrition: Bool
    public var messages: [CoachMessage]

    public init(availability: CoachAvailability, nutrition: Bool, messages: [CoachMessage]) {
        self.availability = availability
        self.nutrition = nutrition
        self.messages = messages
    }
}

/// Why a coach request didn't work.
public enum CoachProblem: Error, Equatable, Sendable {
    /// Offline, signed out, a rate limit or an unexpected answer. Worth a retry.
    case unavailable
    /// Today's AI quota is used up.
    case quotaExceeded
    /// The AI training/coach consent isn't given.
    case consentRequired
    /// The health data consent isn't given; nothing can be read.
    case healthConsentRequired
    /// AI is switched off on the server.
    case notConfigured
    /// The change is gone, e.g. the history was deleted on another device.
    case notFound
    /// Something the change touched was changed since, so it can't be undone.
    case changeConflict
}

/// The coach chat (`/v1/ai/coach`): the thread, sending a message, undoing a change and deleting the history.
public struct APICoachSource: Sendable {
    /// A turn may take the model a while (several tool calls); the server gives up after two minutes. The client to
    /// send messages with waits this long (`AuthModel.sessionClient(timeout:)`).
    public static let turnTimeout: TimeInterval = 150

    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    public func thread() async throws(CoachProblem) -> CoachThread {
        let response: Operations.getCoachThread.Output
        do {
            response = try await client.getCoachThread()
        } catch {
            throw .unavailable
        }
        switch response {
        case .ok(let ok):
            guard let body = try? ok.body.json else { throw .unavailable }
            return try Self.thread(body)
        case .forbidden(let forbidden):
            throw Self.problem(code: try? forbidden.body.application_problem_plus_json.code)
        default:
            throw .unavailable
        }
    }

    /// Sends a message; the answer is it and the coach's reply.
    public func send(_ text: String) async throws(CoachProblem) -> (message: CoachMessage, reply: CoachMessage) {
        let response: Operations.sendCoachMessage.Output
        do {
            response = try await client.sendCoachMessage(body: .json(.init(text: text)))
        } catch {
            throw .unavailable
        }
        switch response {
        case .ok(let ok):
            guard let body = try? ok.body.json else { throw .unavailable }
            return (try Self.message(body.message), try Self.message(body.reply))
        case .forbidden(let forbidden):
            throw Self.problem(code: try? forbidden.body.application_problem_plus_json.code)
        case .tooManyRequests(let tooMany):
            throw Self.problem(code: try? tooMany.body.application_problem_plus_json.code)
        case .serviceUnavailable(let unavailable):
            throw Self.problem(code: try? unavailable.body.application_problem_plus_json.code)
        default:
            throw .unavailable
        }
    }

    /// Undoes a change; the answer is its card, now undone. A card of a kind this build doesn't know comes back nil.
    public func undo(_ id: UUID) async throws(CoachProblem) -> CoachCard? {
        let response: Operations.undoCoachChange.Output
        do {
            response = try await client.undoCoachChange(path: .init(id: id.uuidString.lowercased()))
        } catch {
            throw .unavailable
        }
        switch response {
        case .ok(let ok):
            guard let body = try? ok.body.json else { throw .unavailable }
            return Self.card(body)
        case .notFound:
            throw .notFound
        case .conflict:
            throw .changeConflict
        case .forbidden(let forbidden):
            throw Self.problem(code: try? forbidden.body.application_problem_plus_json.code)
        default:
            throw .unavailable
        }
    }

    /// Deletes the whole history. The changes the coach made stay.
    public func deleteHistory() async throws(CoachProblem) {
        let response: Operations.deleteCoachThread.Output
        do {
            response = try await client.deleteCoachThread()
        } catch {
            throw .unavailable
        }
        guard case .noContent = response else { throw .unavailable }
    }

    static func thread(_ thread: Components.Schemas.CoachThread) throws(CoachProblem) -> CoachThread {
        let availability: CoachAvailability =
            switch thread.availability {
            case "available": .available
            case "ai_consent_required": .consentRequired
            default: .notConfigured
            }
        var messages: [CoachMessage] = []
        for message in thread.messages {
            messages.append(try Self.message(message))
        }
        return CoachThread(availability: availability, nutrition: thread.nutrition, messages: messages)
    }

    static func message(_ message: Components.Schemas.CoachMessage) throws(CoachProblem) -> CoachMessage {
        guard let id = UUID(uuidString: message.id) else { throw .unavailable }
        return CoachMessage(
            id: id, role: message.role == "user" ? .user : .assistant, text: message.text,
            cards: message.cards.compactMap(Self.card), createdAt: message.createdAt)
    }

    /// A card this build can show, or nil for an unknown kind or action, or a kind without its payload.
    static func card(_ card: Components.Schemas.CoachCard) -> CoachCard? {
        let action: CoachCard.Action? =
            switch card.action {
            case "created": .created
            case "updated": .updated
            case "deleted": .deleted
            default: nil
            }
        guard let id = UUID(uuidString: card.id), let action, let content = content(card) else { return nil }
        return CoachCard(id: id, action: action, undoneAt: card.undoneAt, content: content)
    }

    private static func content(_ card: Components.Schemas.CoachCard) -> CoachCard.Content? {
        switch card.kind {
        case "meal":
            return card.meal.map { .meal(Self.meal($0)) }
        case "recipe":
            guard let recipe = card.recipe, let recipeId = UUID(uuidString: recipe.recipeId) else { return nil }
            return .recipe(
                CoachRecipeCard(
                    recipeId: recipeId, name: recipe.name, servings: recipe.servings, totalGrams: recipe.totalGrams,
                    ingredients: recipe.ingredients.map(Self.ingredient), nutrients: Self.macros(recipe.nutrients)))
        case "dish":
            guard let dish = card.dish, let dishId = UUID(uuidString: dish.dishId) else { return nil }
            return .dish(
                CoachDishCard(
                    dishId: dishId, name: dish.name, cookedOn: dish.cookedOn, finished: dish.finished,
                    remainingFraction: dish.remainingFraction, ingredients: dish.ingredients.map(Self.ingredient),
                    nutrients: Self.macros(dish.nutrients),
                    portions: dish.portions.map {
                        .init(
                            id: $0.entryId, date: $0.date, meal: $0.meal, fraction: $0.fraction,
                            energyKcal: $0.energyKcal)
                    }))
        case "workout":
            return card.workout.flatMap(Self.workout).map { .workout($0) }
        case "routine":
            return card.routine.flatMap(Self.routine).map { .routine($0) }
        default:
            return enduranceContent(card)
        }
    }

    private static func meal(_ meal: Components.Schemas.CoachMealCard) -> CoachMealCard {
        CoachMealCard(
            date: meal.date, meal: meal.meal,
            items: meal.items.map {
                .init(
                    id: $0.entryId, name: $0.name, amount: $0.amount, amountUnit: $0.amountUnit,
                    servingCount: $0.servingCount, servingUnit: $0.servingUnit, energyKcal: $0.nutrients.energyKcal,
                    changed: $0.changed, removed: $0.removed)
            },
            totals: Self.macros(meal.totals))
    }

    private static func ingredient(_ ingredient: Components.Schemas.CoachCardIngredient) -> CoachIngredient {
        CoachIngredient(
            name: ingredient.name, amount: ingredient.amount, amountUnit: ingredient.amountUnit,
            energyKcal: ingredient.energyKcal)
    }

    private static func macros(_ macros: Components.Schemas.CoachMacros) -> CoachMacros {
        CoachMacros(
            energyKcal: macros.energyKcal, protein: macros.protein, carbohydrate: macros.carbohydrate, fat: macros.fat)
    }

    /// The problem codes the endpoints answer with; any other (e.g. `rate_limited`) is worth a retry.
    static func problem(code: String?) -> CoachProblem {
        switch code {
        case "ai_quota_exceeded": .quotaExceeded
        case "ai_consent_required": .consentRequired
        case "consent_required": .healthConsentRequired
        case "ai_unavailable": .notConfigured
        case "coach_change_conflict": .changeConflict
        default: .unavailable
        }
    }
}
