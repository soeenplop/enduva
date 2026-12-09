import CryptoKit
import EnduvaAPIClient
import Foundation

/// What the user keeps of one recognised item: a catalog match or the AI's own estimate, and the amount.
public struct RecognitionChoice: Sendable, Hashable {
    public enum Pick: Sendable, Hashable {
        /// The item's catalog match at this index (`RecognitionDraft.catalogMatches`).
        case match(Int)
        /// The item's own nutrient estimate, scaled to the amount.
        case estimate
    }

    public var pick: Pick
    /// In g, or ml for a food measured in ml.
    public var grams: Double
    public var included = true

    public init(pick: Pick, grams: Double, included: Bool = true) {
        self.pick = pick
        self.grams = grams
        self.included = included
    }
}

/// Where a recognition's entries go: the meal and day, and the recognition's source (`ai_photo` or `ai_text`).
public struct RecognitionTarget: Sendable, Hashable {
    public var meal: DiaryMeal
    /// `YYYY-MM-DD`.
    public var date: String
    public var source: AiRecognition.sourcePayload

    public init(meal: DiaryMeal, date: String, source: AiRecognition.sourcePayload) {
        self.meal = meal
        self.date = date
        self.source = source
    }
}

/// A confirmed item's diary entry, keyed by the item, so logging it again finds the entry written before.
public struct RecognizedEntry: Sendable, Hashable {
    public let itemId: String
    public let entry: DiaryEntryData

    public init(itemId: String, entry: DiaryEntryData) {
        self.itemId = itemId
        self.entry = entry
    }
}

/// Turns recognised items into diary entries (tasks 3.8b and 3.8d): a catalog match is logged like a food from the
/// catalog, the AI estimate like a quick-add with a name and amount. Either way the entry's source is the
/// recognition's (`ai_photo` or `ai_text`).
public enum RecognitionDraft {
    /// The item's catalog candidates, best first; without the `ai_estimate` stand-in, as the estimate is always
    /// offered.
    public static func catalogMatches(_ item: AiRecognitionItem) -> [AiRecognitionMatch] {
        item.matches.filter { $0.source != .ai_estimate && $0.ref != nil }
    }

    /// The best catalog match, else the estimate, with the AI's amount.
    public static func defaultChoice(_ item: AiRecognitionItem) -> RecognitionChoice {
        RecognitionChoice(pick: catalogMatches(item).isEmpty ? .estimate : .match(0), grams: item.grams)
    }

    /// The food a catalog match stands for, with the values per 100 g or ml the match carries. The full food from the
    /// catalog replaces it when it can be read.
    public static func food(_ match: AiRecognitionMatch) -> LoggableFood? {
        guard let ref = match.ref, let source = DiaryFoodSource(rawValue: match.source.rawValue) else { return nil }
        return LoggableFood(
            source: source, ref: ref, name: match.name, brand: match.brand, basis: match.basis == .ml ? .ml : .g,
            nutrients: DiaryNutrients(
                energyKcal: match.energyKcal, protein: match.protein, fat: match.fat,
                carbohydrate: match.carbohydrate),
            servings: [])
    }

    /// The picked catalog match, nil for the estimate.
    public static func match(_ item: AiRecognitionItem, _ choice: RecognitionChoice) -> AiRecognitionMatch? {
        guard case .match(let index) = choice.pick else { return nil }
        let matches = catalogMatches(item)
        return matches.indices.contains(index) ? matches[index] : nil
    }

    /// The diary entry for an included item; `food` is the picked match's food from the catalog when it was read.
    /// Nil when the item is left out or its values are out of the API's bounds.
    public static func entry(
        _ item: AiRecognitionItem, _ choice: RecognitionChoice, food: LoggableFood?, to target: RecognitionTarget
    ) -> DiaryEntryData? {
        guard choice.included, DiaryLimits.isAmount(choice.grams) else { return nil }
        var entry: DiaryEntryData
        if let match = match(item, choice), let food = food ?? Self.food(match) {
            entry = Diary.entry(food, .base(choice.grams), choice.grams, meal: target.meal, date: target.date)
        } else {
            entry = DiaryEntryData(
                date: target.date, meal: target.meal, name: String(item.name.prefix(DiaryLimits.nameLength)),
                amount: choice.grams, amountUnit: .g, nutrients: estimate(item, grams: choice.grams), source: .manual)
        }
        entry.source = target.source == .ai_photo ? .ai_photo : .ai_text
        return DiaryLimits.isValid(entry) ? entry : nil
    }

    /// The item's own estimate, scaled from its grams to `grams`.
    public static func estimate(_ item: AiRecognitionItem, grams: Double) -> DiaryNutrients {
        let own = item.nutrients
        return DiaryMath.scale(
            DiaryNutrients(
                energyKcal: own.energyKcal, energyKj: own.energyKj, protein: own.protein, fat: own.fat,
                saturatedFat: own.saturatedFat, carbohydrate: own.carbohydrate, sugar: own.sugar, fibre: own.fibre,
                salt: own.salt, water: own.water, alcohol: own.alcohol),
            by: grams / item.grams)
    }

    /// The energy of a choice, for the review's preview.
    public static func kcal(_ item: AiRecognitionItem, _ choice: RecognitionChoice) -> Double? {
        if let match = match(item, choice) { return match.energyKcal.map { DiaryMath.round($0 * choice.grams / 100) } }
        return estimate(item, grams: choice.grams).energyKcal
    }
}

extension Diary {
    /// Logs the confirmed items of a recognition. Every entry is checked before the first is written, and each gets an
    /// id derived from the account, the recognition and the item (`recognizedEntryId`, as on the web), so confirming
    /// again after a partial write or a crash skips the entries already in the diary instead of adding them twice.
    /// Each write is one outbox mutation that keeps its id until the server answers it for good.
    public func logRecognized(recognitionId: String, refined: Bool, _ entries: [RecognizedEntry]) async throws {
        guard !entries.isEmpty, entries.allSatisfy({ DiaryLimits.isValid($0.entry) }) else {
            throw DiaryError.invalidAmount
        }
        for recognized in entries {
            let id = Self.recognizedEntryId(
                account: engine.account, recognitionId: recognitionId, refined: refined, itemId: recognized.itemId)
            if try await engine.item(DiaryEntryEntity.self, id: id) != nil { continue }
            try await engine.create(DiaryEntryEntity.self, id: id, recognized.entry)
        }
    }

    /// Namespace of the recognised entries' ids, the web's (`apps/web/src/nutrition/entry-ids.server.ts`).
    static let recognizedEntryNamespace = UUID(uuidString: "b6f1b0c2-3f4e-4d8a-9c1e-5a7d2e8f9b30")!

    /// The entry id of a recognised item: UUIDv5 of `<user>:<recognition>:<first|refined>:<item>`, the same as the
    /// web's, so either client meets an entry the other wrote. Item ids are stable within the current items; the
    /// refined items replace the first ones, so the phase counts.
    static func recognizedEntryId(account: UUID, recognitionId: String, refined: Bool, itemId: String) -> UUID {
        let name = "\(account.uuidString.lowercased()):\(recognitionId):\(refined ? "refined" : "first"):\(itemId)"
        return UUID.v5(name, namespace: recognizedEntryNamespace)
    }
}

extension UUID {
    /// An RFC 9562 version 5 UUID: SHA-1 of the namespace and the name.
    static func v5(_ name: String, namespace: UUID) -> UUID {
        var data = withUnsafeBytes(of: namespace.uuid) { Data($0) }
        data.append(Data(name.utf8))
        var bytes = Array(Insecure.SHA1.hash(data: data).prefix(16))
        bytes[6] = (bytes[6] & 0x0F) | 0x50
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        return UUID(
            uuid: (
                bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7], bytes[8], bytes[9],
                bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
            ))
    }
}
