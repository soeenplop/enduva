import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

@Suite struct CoachSourceTests {
    private static let macros = Components.Schemas.CoachMacros(
        energyKcal: 500, protein: 30, carbohydrate: 60, fat: 15)

    private static func card(kind: String, action: String = "created") -> Components.Schemas.CoachCard {
        Components.Schemas.CoachCard(
            id: UUID().uuidString.lowercased(), kind: kind, action: action,
            meal: .init(
                date: "2026-12-13", meal: "lunch",
                items: [
                    .init(
                        entryId: UUID().uuidString.lowercased(), name: "Oats", amount: 80, amountUnit: "g",
                        nutrients: macros, changed: true, removed: false)
                ], totals: macros),
            recipe: .init(
                recipeId: UUID().uuidString.lowercased(), name: "Porridge", servings: 2,
                ingredients: [.init(name: "Oats", amount: 80, amountUnit: "g", energyKcal: 300)], nutrients: macros))
    }

    @Test func mapsTheThreadAndSkipsUnknownCards() throws {
        let message = Components.Schemas.CoachMessage(
            id: UUID().uuidString.lowercased(), role: "assistant", text: "Logged it.",
            cards: [Self.card(kind: "meal"), Self.card(kind: "planWeek"), Self.card(kind: "recipe", action: "merged")],
            createdAt: Date(timeIntervalSince1970: 0))
        let thread = try APICoachSource.thread(
            .init(availability: "available", nutrition: true, messages: [message]))
        #expect(thread.availability == .available)
        #expect(thread.nutrition)
        #expect(thread.messages.count == 1)
        #expect(thread.messages[0].role == .assistant)
        let cards = thread.messages[0].cards
        #expect(cards.count == 1)
        guard case .meal(let meal) = cards[0].content else {
            Issue.record("expected a meal card")
            return
        }
        #expect(meal.meal == "lunch")
        #expect(meal.items[0].energyKcal == 500)
        #expect(meal.items[0].changed)
    }

    @Test func aKindWithoutItsPayloadIsSkipped() {
        #expect(APICoachSource.card(Self.card(kind: "dish")) == nil)
        #expect(APICoachSource.card(Self.card(kind: "recipe")) != nil)
    }

    @Test func unknownAvailabilityIsNotConfigured() throws {
        let thread = try APICoachSource.thread(.init(availability: "paused", nutrition: false, messages: []))
        #expect(thread.availability == .notConfigured)
        let consent = try APICoachSource.thread(
            .init(availability: "ai_consent_required", nutrition: false, messages: []))
        #expect(consent.availability == .consentRequired)
    }

    @Test func mapsTheProblems() {
        #expect(APICoachSource.problem(code: "ai_quota_exceeded") == .quotaExceeded)
        #expect(APICoachSource.problem(code: "ai_consent_required") == .consentRequired)
        #expect(APICoachSource.problem(code: "consent_required") == .healthConsentRequired)
        #expect(APICoachSource.problem(code: "ai_unavailable") == .notConfigured)
        #expect(APICoachSource.problem(code: "coach_change_conflict") == .changeConflict)
        #expect(APICoachSource.problem(code: "rate_limited") == .unavailable)
        #expect(APICoachSource.problem(code: nil) == .unavailable)
    }
}

@MainActor @Suite struct CoachChatModelTests {
    private static let cardId = UUID()
    private static let card = CoachCard(
        id: cardId, action: .created,
        content: .meal(.init(date: "2026-12-13", meal: "lunch", items: [], totals: .init())))

    private static func message(_ role: CoachMessage.Role, _ text: String, cards: [CoachCard] = []) -> CoachMessage {
        CoachMessage(id: UUID(), role: role, text: text, cards: cards, createdAt: .now)
    }

    private final class Calls {
        var changed = 0
        var deleted = 0
        var active = true
    }

    private func model(
        thread: CoachThread = CoachThread(availability: .available, nutrition: true, messages: []),
        send: @escaping @MainActor (String) async throws -> (message: CoachMessage, reply: CoachMessage) = { _ in
            throw CoachProblem.unavailable
        },
        undo: @escaping @MainActor (UUID) async throws -> CoachCard? = { _ in nil },
        calls: Calls = Calls()
    ) -> CoachChatModel {
        CoachChatModel(
            requests: .init(
                thread: { thread }, send: send, undo: undo, deleteHistory: { calls.deleted += 1 }),
            changed: { calls.changed += 1 })
    }

    @Test func loadsTheThread() async {
        let first = Self.message(.user, "Hi")
        let model = model(thread: .init(availability: .available, nutrition: false, messages: [first]))
        await model.load()
        #expect(model.state == .loaded)
        #expect(model.messages == [first])
        #expect(!model.nutrition)
        #expect(model.canSend)
    }

    @Test func sendingAddsTheMessageAndTheReplyAndSyncsAfterChanges() async {
        let calls = Calls()
        let model = model(
            send: { text in (Self.message(.user, text), Self.message(.assistant, "Done.", cards: [Self.card])) },
            calls: calls)
        await model.load()
        #expect(await model.send("  Log my lunch  "))
        #expect(model.messages.map(\.text) == ["Log my lunch", "Done."])
        #expect(model.pending == nil)
        #expect(calls.changed == 1)
    }

    @Test func aReplyWithoutChangesDoesNotSync() async {
        let calls = Calls()
        let model = model(send: { text in (Self.message(.user, text), Self.message(.assistant, "Hi.")) }, calls: calls)
        await model.load()
        #expect(await model.send("Hello"))
        #expect(calls.changed == 0)
    }

    @Test func anEmptyMessageIsNotSent() async {
        let model = model(send: { _ in
            Issue.record("sent")
            throw CoachProblem.unavailable
        })
        await model.load()
        #expect(!(await model.send("   ")))
    }

    @Test func aQuotaErrorKeepsTheTextAndSaysSo() async {
        let model = model(send: { _ in throw CoachProblem.quotaExceeded })
        await model.load()
        #expect(!(await model.send("Hello")))
        #expect(model.notice == .quotaExceeded)
        #expect(model.messages.isEmpty)
    }

    @Test func aMissingConsentTurnsSendingOff() async {
        let model = model(send: { _ in throw CoachProblem.consentRequired })
        await model.load()
        await model.send("Hello")
        #expect(model.availability == .consentRequired)
        #expect(!model.canSend)
    }

    @Test func undoMarksTheCardAndSyncs() async {
        let calls = Calls()
        let undoneAt = Date(timeIntervalSince1970: 9)
        var undone = Self.card
        undone.undoneAt = undoneAt
        let model = model(
            thread: .init(
                availability: .available, nutrition: true,
                messages: [Self.message(.assistant, "Done.", cards: [Self.card])]),
            undo: { _ in undone }, calls: calls)
        await model.load()
        await model.undo(Self.cardId)
        #expect(model.messages[0].cards[0].undoneAt == undoneAt)
        #expect(calls.changed == 1)
        #expect(model.undoing.isEmpty)
    }

    @Test func aConflictingUndoSaysSoAndKeepsTheCard() async {
        let calls = Calls()
        let model = model(
            thread: .init(
                availability: .available, nutrition: true,
                messages: [Self.message(.assistant, "Done.", cards: [Self.card])]),
            undo: { _ in throw CoachProblem.changeConflict }, calls: calls)
        await model.load()
        await model.undo(Self.cardId)
        #expect(model.notice == .changeConflict)
        #expect(model.messages[0].cards[0].undoneAt == nil)
        #expect(calls.changed == 0)
    }

    @Test func deletingTheHistoryEmptiesTheThread() async {
        let calls = Calls()
        let model = model(
            thread: .init(availability: .available, nutrition: true, messages: [Self.message(.user, "Hi")]),
            calls: calls)
        await model.load()
        await model.deleteHistory()
        #expect(model.messages.isEmpty)
        #expect(calls.deleted == 1)
    }

    @Test func aMissingHealthConsentShowsItsHintAndStillDeletes() async {
        let calls = Calls()
        let model = CoachChatModel(
            requests: .init(
                thread: { throw CoachProblem.healthConsentRequired }, send: { _ in throw CoachProblem.unavailable },
                undo: { _ in nil }, deleteHistory: { calls.deleted += 1 }))
        await model.load()
        #expect(model.state == .healthConsentRequired)
        #expect(!model.canSend)
        #expect(model.canDeleteHistory)
        await model.deleteHistory()
        #expect(calls.deleted == 1)
        #expect(model.cleared)
        #expect(!model.canDeleteHistory)
    }

    @Test func newHistoryAfterADeleteCanBeDeletedWithoutTheHealthConsent() async {
        let calls = Calls()
        calls.active = false
        let model = CoachChatModel(
            requests: .init(
                thread: {
                    guard calls.active else { throw CoachProblem.healthConsentRequired }
                    return CoachThread(availability: .available, nutrition: true, messages: [])
                },
                send: { text in (Self.message(.user, text), Self.message(.assistant, "Hi.")) },
                undo: { _ in nil }, deleteHistory: { calls.deleted += 1 }))
        // Deleted without the consent, then the consent is given again and a new message sent.
        await model.load()
        await model.deleteHistory()
        #expect(!model.canDeleteHistory)
        calls.active = true
        await model.load()
        #expect(!model.cleared)
        #expect(await model.send("Hello"))
        #expect(model.canDeleteHistory)
        // The consent is withdrawn again: the new history can still be deleted, and isn't shown as deleted.
        calls.active = false
        await model.load()
        #expect(model.state == .healthConsentRequired)
        #expect(!model.cleared)
        #expect(model.canDeleteHistory)
        await model.deleteHistory()
        #expect(calls.deleted == 2)
    }

    @Test func aFailedFirstLoadShowsTheRetry() async {
        let model = CoachChatModel(
            requests: .init(
                thread: { throw CoachProblem.unavailable }, send: { _ in throw CoachProblem.unavailable },
                undo: { _ in nil }, deleteHistory: {}))
        await model.load()
        #expect(model.state == .failed)
    }

    @Test func sessionBoundRequestsDropCallsAfterASwitch() async {
        let session = Calls()
        let requests = CoachChatModel.Requests(
            thread: { CoachThread(availability: .available, nutrition: true, messages: []) },
            send: { _ in throw CoachProblem.unavailable }, undo: { _ in nil }, deleteHistory: {}
        ).bound(to: UUID(), isActive: { _ in session.active })
        let model = CoachChatModel(requests: requests)
        session.active = false
        await model.load()
        #expect(model.state == .loading)
    }
}
