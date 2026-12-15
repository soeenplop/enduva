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

/// What the user keeps of a recognised dish (#612): the share eaten, and whether to keep it as a recipe.
public struct RecognitionDishChoice: Sendable, Hashable {
    /// In (0, 1].
    public var share: Double
    public var recipe = false

    public init(share: Double, recipe: Bool = false) {
        self.share = share
        self.recipe = recipe
    }

    public var isValid: Bool { share > 0 && share <= 1 }
}

/// A confirmed recognised dish (#612): the dish's ingredients at the whole dish's amounts, the share eaten, and whether
/// to keep it as a recipe. Keyed by the recognition's dish, so logging it again finds what was written before.
public struct RecognizedDish: Sendable, Hashable {
    public let dishId: String
    public let name: String
    /// In (0, 1].
    public let fraction: Double
    public let recipe: Bool
    public let ingredients: [DishIngredient]

    public init(dishId: String, name: String, fraction: Double, recipe: Bool, ingredients: [DishIngredient]) {
        self.dishId = dishId
        self.name = name
        self.fraction = fraction
        self.recipe = recipe
        self.ingredients = ingredients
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

    /// The dishes of a recognition, each with its items in order, and the items in no dish.
    public static func groups(_ recognition: AiRecognition) -> (
        dishes: [(dish: AiRecognitionDish, items: [AiRecognitionItem])], loose: [AiRecognitionItem]
    ) {
        let byId = Dictionary(recognition.items.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let dishes = (recognition.dishes ?? []).map { dish in (dish: dish, items: dish.itemIds.compactMap { byId[$0] })
        }
        let inDish = Set(dishes.flatMap { $0.items.map(\.id) })
        return (dishes, recognition.items.filter { !inDish.contains($0.id) })
    }

    /// The included items of a recognition with their choices, in its order, dishes' items too: what becomes the
    /// ingredients of a recipe or dish being edited (#649). An item without a choice keeps its default.
    public static func kept(_ recognition: AiRecognition, choices: [String: RecognitionChoice]) -> [(
        item: AiRecognitionItem, choice: RecognitionChoice
    )] {
        recognition.items.compactMap { item in
            let choice = choices[item.id] ?? defaultChoice(item)
            return choice.included ? (item, choice) : nil
        }
    }

    /// The dish's choice the review starts with: the share the input named, else the whole dish; no recipe.
    public static func defaultChoice(_ dish: AiRecognitionDish) -> RecognitionDishChoice {
        RecognitionDishChoice(share: dish.eatenFraction ?? 1)
    }

    /// An included item as a dish's ingredient, at the whole dish's amount; nil when left out or out of bounds.
    public static func ingredient(_ item: AiRecognitionItem, _ choice: RecognitionChoice, food: LoggableFood?)
        -> DishIngredient?
    {
        let target = RecognitionTarget(meal: .snack, date: "2000-01-01", source: .ai_text)
        guard let entry = entry(item, choice, food: food, to: target), let amount = entry.amount else { return nil }
        let ingredient = DishIngredient(
            foodSource: entry.foodSource.flatMap { .init(rawValue: $0.rawValue) }, foodRef: entry.foodRef,
            name: entry.name ?? item.name, amount: amount,
            amountUnit: entry.amountUnit == .ml ? .ml : .g, nutrients: entry.nutrients)
        return DiaryLimits.isValid(ingredient) ? ingredient : nil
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
    ///
    /// A recognised dish (#612) becomes a dish cooked on the day, a recipe it links to if asked, and a diary entry of
    /// the share eaten, the rest left as leftovers. Their ids come from the dish (`dish:<id>`, `…:recipe`, `…:entry`),
    /// the web's too, so neither client writes them twice. The three are written together in one local write (and so
    /// one push), and a dish found written already is left as it is: a recipe never exists without its dish.
    public func logRecognized(
        recognitionId: String, refined: Bool, _ entries: [RecognizedEntry], dishes: [RecognizedDish] = [],
        target: RecognitionTarget? = nil
    ) async throws {
        let dishesValid = dishes.allSatisfy { dish in
            dish.fraction > 0 && dish.fraction <= 1
                && DiaryLimits.isValid(Self.recognizedDish(dish, recipeId: nil, on: "2000-01-01"))
        }
        guard !entries.isEmpty || !dishes.isEmpty, entries.allSatisfy({ DiaryLimits.isValid($0.entry) }), dishesValid,
            dishes.isEmpty || target != nil
        else {
            throw DiaryError.invalidAmount
        }
        let id = { (key: String) in
            Self.recognizedEntryId(
                account: self.engine.account, recognitionId: recognitionId, refined: refined, itemId: key)
        }
        for recognized in entries {
            let entryId = id(recognized.itemId)
            if try await engine.item(DiaryEntryEntity.self, id: entryId) != nil { continue }
            try await engine.create(DiaryEntryEntity.self, id: entryId, recognized.entry)
        }
        guard let target else { return }
        for dish in dishes {
            let dishId = id("dish:\(dish.dishId)")
            // Written by an earlier confirm (this device's, an interrupted one or the web's): kept as it is.
            if try await engine.item(DishEntity.self, id: dishId) != nil { continue }
            let recipeId = dish.recipe ? id("dish:\(dish.dishId):recipe") : nil
            let data = Self.recognizedDish(dish, recipeId: recipeId, on: target.date)
            var entry = Self.dishEntry(data, id: dishId, fraction: dish.fraction, meal: target.meal, date: target.date)
            entry.source = target.source == .ai_photo ? .ai_photo : .ai_text
            var creations: [SyncCreation] = []
            if let recipeId {
                creations.append(
                    try SyncCreation(
                        RecipeEntity.self, id: recipeId,
                        RecipeData(name: data.name, ingredients: data.ingredients, servings: nil, totalGrams: nil)))
            }
            creations.append(try SyncCreation(DishEntity.self, id: dishId, data))
            creations.append(try SyncCreation(DiaryEntryEntity.self, id: id("dish:\(dish.dishId):entry"), entry))
            try await engine.create(creations)
        }
    }

    /// A recognised dish as cooked on `date`, from scratch or linked to its new recipe.
    static func recognizedDish(_ dish: RecognizedDish, recipeId: UUID?, on date: String) -> DishData {
        DishData(
            recipeId: recipeId?.wire, name: String(dish.name.prefix(DiaryLimits.nameLength)),
            ingredients: dish.ingredients,
            servings: nil, totalGrams: nil, cookedOn: date, finished: false)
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
