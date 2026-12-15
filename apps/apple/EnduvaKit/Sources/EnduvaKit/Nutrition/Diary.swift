import EnduvaAPIClient
import Foundation

/// One day of the diary as this device has it, unsent changes included.
public struct DiaryDay: Sendable {
    public let date: String
    /// The day's entries, oldest first.
    public let entries: [SyncItem<DiaryEntryData>]
    public let water: [SyncItem<WaterEntryData>]

    public init(date: String, entries: [SyncItem<DiaryEntryData>], water: [SyncItem<WaterEntryData>]) {
        self.date = date
        self.entries = entries
        self.water = water
    }

    public func entries(of meal: DiaryMeal) -> [SyncItem<DiaryEntryData>] {
        entries.filter { $0.payload.meal == meal }
    }

    public var totals: DiaryNutrients { DiaryMath.total(entries.map(\.payload.nutrients)) }

    public func totals(of meal: DiaryMeal) -> DiaryNutrients {
        DiaryMath.total(entries(of: meal).map(\.payload.nutrients))
    }

    public var waterMl: Double { water.reduce(0) { $0 + $1.payload.amountMl } }
}

/// The nutrition diary on this device: every change goes to the sync store and its outbox (offline-first, ADR-0004)
/// and is sent with the next sync, so logging works without a connection.
public struct Diary: Sendable {
    let engine: SyncEngine
    let now: @Sendable () -> Date

    /// The account whose diary this is.
    public var account: UUID { engine.account }
    let timeZone: @Sendable () -> TimeZone
    /// Catalog foods read or marked as favourite, for logging them offline.
    public let foods: FoodCache

    public init(
        engine: SyncEngine, foods: FoodCache = FoodCache(file: nil), now: @escaping @Sendable () -> Date = Date.init,
        timeZone: @escaping @Sendable () -> TimeZone = { .current }
    ) {
        self.engine = engine
        self.foods = foods
        self.now = now
        self.timeZone = timeZone
    }

    /// The entities whose sync notices the diary shows.
    static let entityKeys: Set<String> = [
        DiaryEntryEntity.key, WaterEntryEntity.key, CustomFoodEntity.key, FavouriteFoodEntity.key,
        BodyMetricEntity.key, RecipeEntity.key, DishEntity.key,
    ]

    /// Changes of the diary the server didn't take (a conflict, a rejected or expired write), oldest first.
    public func notices() async throws -> [SyncNotice] {
        try await engine.notices().filter { Self.entityKeys.contains($0.entity) }
    }

    public func dismiss(_ notice: SyncNotice) async throws { try await engine.dismiss(notice) }

    /// How many changes wait to be sent.
    public func pendingCount() async throws -> Int { try await engine.pendingCount() }

    /// Today in the user's time zone.
    public var today: String { DiaryMath.day(now(), timeZone: timeZone()) }

    // MARK: Reading

    public func day(_ date: String) async throws -> DiaryDay {
        DiaryDay(
            date: date,
            entries: try await engine.items(DiaryEntryEntity.self).filter { $0.payload.date == date },
            water: try await engine.items(WaterEntryEntity.self).filter { $0.payload.date == date })
    }

    /// The foods logged most recently, each once, newest first.
    public func recents(limit: Int = 20) async throws -> [LoggableFood] {
        // Ids are UUIDv7, so within a day the later id is the later entry.
        let entries = try await engine.items(DiaryEntryEntity.self)
            .sorted { ($0.payload.date, $0.id.uuidString) > ($1.payload.date, $1.id.uuidString) }
        var seen = Set<String>()
        return entries.compactMap { LoggableFood(entry: $0.payload) }.filter { seen.insert($0.id).inserted }
            .prefix(limit).map(\.self)
    }

    public func customFoods() async throws -> [SyncItem<CustomFoodData>] {
        try await engine.items(CustomFoodEntity.self)
            .sorted { $0.payload.name.localizedStandardCompare($1.payload.name) == .orderedAscending }
    }

    public func favourites() async throws -> [SyncItem<FavouriteFoodData>] {
        try await engine.items(FavouriteFoodEntity.self)
            .sorted { $0.payload.name.localizedStandardCompare($1.payload.name) == .orderedAscending }
    }

    /// A food this device knows without a connection: a custom food, a cached catalog food, else the latest entry of
    /// it.
    public func localFood(source: DiaryFoodSource, ref: String) async throws -> LoggableFood? {
        if source == .custom, let id = UUID(uuidString: ref),
            let food = try await engine.item(CustomFoodEntity.self, id: id)
        {
            return LoggableFood(custom: id, food.payload)
        }
        if let cached = await foods.food("\(source.rawValue)/\(ref)") { return cached }
        return try await recents(limit: .max).first { $0.source == source && $0.ref == ref }
    }

    /// The food of a logged entry as this device knows it, for its picture and details: a custom food, a cached catalog
    /// food (with its photo once read), else the entry's own name and values, never another entry's. Nil for a quick-add or a dish portion.
    public func entryFood(_ entry: DiaryEntryData) async -> LoggableFood? {
        guard let logged = LoggableFood(entry: entry) else { return nil }
        if logged.source == .custom, let id = UUID(uuidString: logged.ref),
            let food = try? await engine.item(CustomFoodEntity.self, id: id)
        {
            return LoggableFood(custom: id, food.payload)
        }
        return await foods.food("\(logged.source.rawValue)/\(logged.ref)") ?? logged
    }

    /// The latest weight on or before `date`, in kg.
    public func latestWeight(onOrBefore date: String) async throws -> Double? {
        try await engine.items(BodyMetricEntity.self)
            .filter { $0.payload.kind == .weight }
            .filter {
                DiaryMath.day($0.payload.measuredAt, timeZone: TimeZone(identifier: $0.payload.timeZone) ?? .gmt)
                    <= date
            }
            .max { $0.payload.measuredAt < $1.payload.measuredAt }?.payload.value
    }

    /// The latest weight this device has, logged here, on the web or imported from Apple Health.
    public func latestWeight() async throws -> BodyMetricData? {
        try await engine.items(BodyMetricEntity.self)
            .filter { $0.payload.kind == .weight }
            .max { $0.payload.measuredAt < $1.payload.measuredAt }?.payload
    }

    // MARK: Entries

    /// Logs a portion of a food; the snapshot is computed from its values per 100 g or ml. `via` is how the food was
    /// found, e.g. `.barcode` for a scan.
    @discardableResult
    public func log(
        _ food: LoggableFood, _ portion: Portion, meal: DiaryMeal, date: String,
        via: DiaryEntrySource = .manual
    ) async throws -> UUID {
        guard let amount = portion.amount(of: food) else { throw DiaryError.invalidAmount }
        var entry = Self.entry(food, portion, amount, meal: meal, date: date)
        entry.source = via
        guard DiaryLimits.isValid(entry) else { throw DiaryError.invalidAmount }
        await foods.remember(food)
        return try await engine.create(DiaryEntryEntity.self, entry)
    }

    /// Logs nutrients without a food, e.g. "Dinner out, 800 kcal".
    @discardableResult
    public func quickAdd(name: String?, nutrients: DiaryNutrients, meal: DiaryMeal, date: String) async throws -> UUID {
        let entry = DiaryEntryData(date: date, meal: meal, name: name, nutrients: nutrients, source: .manual)
        guard DiaryLimits.isValid(entry) else { throw DiaryError.invalidAmount }
        return try await engine.create(DiaryEntryEntity.self, entry)
    }

    /// Changes an entry's meal and, for a food, its portion. The snapshot is recomputed only when the amount changes,
    /// from `food` when it is known, else by scaling the stored one (`DiaryMath.editedSnapshot`).
    public func edit(_ id: UUID, meal: DiaryMeal, portion: Portion?, food: LoggableFood?) async throws {
        let changed = try await engine.modify(DiaryEntryEntity.self, id: id) { entry in
            entry.meal = meal
            guard let portion, let oldAmount = entry.amount else { return true }
            let reference =
                food
                ?? LoggableFood(entry: entry).map {
                    // Without the food, a serving is only known by the grams it had when logged.
                    guard case .serving(let unit, let count) = Portion(entry: entry), count > 0 else { return $0 }
                    return LoggableFood(
                        source: $0.source, ref: $0.ref, name: $0.name, brand: nil, basis: $0.basis,
                        nutrients: $0.nutrients, servings: [.init(unit: unit, grams: oldAmount / count)])
                }
            guard let reference, let amount = portion.amount(of: reference) else { return false }
            var edited = entry
            edited.amount = amount
            Self.setPortion(&edited, portion)
            edited.nutrients = DiaryMath.editedSnapshot(
                stored: entry.nutrients, oldAmount: oldAmount, amount: amount, per100: food?.nutrients)
            guard DiaryLimits.isValid(edited) else { return false }
            entry = edited
            return true
        }
        guard changed else { throw DiaryError.invalidAmount }
    }

    /// Changes a quick-add's label and nutrients.
    public func editQuickAdd(_ id: UUID, name: String?, nutrients: DiaryNutrients, meal: DiaryMeal) async throws {
        let changed = try await engine.modify(DiaryEntryEntity.self, id: id) { entry in
            var edited = entry
            (edited.name, edited.nutrients, edited.meal) = (name, nutrients, meal)
            guard DiaryLimits.isValid(edited) else { return false }
            entry = edited
            return true
        }
        guard changed else { throw DiaryError.invalidAmount }
    }

    public func delete(_ id: UUID) async throws { try await engine.delete(DiaryEntryEntity.self, id: id) }

    static func entry(
        _ food: LoggableFood, _ portion: Portion, _ amount: Double, meal: DiaryMeal, date: String
    ) -> DiaryEntryData {
        var entry = DiaryEntryData(
            date: date, meal: meal, foodSource: .init(rawValue: food.source.rawValue), foodRef: food.ref,
            name: food.name, amount: amount, amountUnit: .init(rawValue: food.basis.rawValue),
            nutrients: DiaryMath.snapshot(per100: food.nutrients, amount: amount), source: .manual)
        setPortion(&entry, portion)
        return entry
    }

    private static func setPortion(_ entry: inout DiaryEntryData, _ portion: Portion) {
        switch portion {
        case .base:
            entry.servingUnit = nil
            entry.servingCount = nil
        case .serving(let unit, let count):
            entry.servingUnit = .init(rawValue: unit.rawValue)
            entry.servingCount = count
        }
    }

    // MARK: Water

    @discardableResult
    public func addWater(ml: Double, date: String) async throws -> UUID {
        guard DiaryLimits.isWater(ml) else { throw DiaryError.invalidAmount }
        return try await engine.create(WaterEntryEntity.self, WaterEntryData(date: date, amountMl: ml))
    }

    public func deleteWater(_ id: UUID) async throws { try await engine.delete(WaterEntryEntity.self, id: id) }

    // MARK: Custom foods and favourites

    @discardableResult
    public func saveCustomFood(_ id: UUID?, _ food: CustomFoodData) async throws -> UUID {
        guard DiaryLimits.isValid(food) else { throw DiaryError.invalidAmount }
        guard let id else { return try await engine.create(CustomFoodEntity.self, food) }
        try await engine.update(CustomFoodEntity.self, id: id, food)
        return id
    }

    public func deleteCustomFood(_ id: UUID) async throws {
        try await engine.delete(CustomFoodEntity.self, id: id)
        // Its favourite would point at nothing.
        for favourite in try await favourites()
        where favourite.payload.foodSource == .custom && favourite.payload.foodRef.refers(to: id) {
            try await engine.delete(FavouriteFoodEntity.self, id: favourite.id)
        }
    }

    /// Marks the food as favourite, or unmarks it. Returns whether it is one now.
    @discardableResult
    public func toggleFavourite(_ food: LoggableFood) async throws -> Bool {
        let existing = try await favourites().filter {
            $0.payload.foodSource == food.source && $0.payload.foodRef == food.ref
        }
        guard existing.isEmpty else {
            for favourite in existing { try await engine.delete(FavouriteFoodEntity.self, id: favourite.id) }
            return false
        }
        await foods.remember(food)
        try await engine.create(
            FavouriteFoodEntity.self, FavouriteFoodData(foodSource: food.source, foodRef: food.ref, name: food.name))
        return true
    }

    // MARK: Body metrics

    /// Logs a weight measured now, in kg.
    @discardableResult
    public func logWeight(kg: Double) async throws -> UUID {
        guard DiaryLimits.isWeight(kg) else { throw DiaryError.invalidAmount }
        return try await engine.create(
            BodyMetricEntity.self,
            BodyMetricData(
                kind: .weight, value: kg, measuredAt: now(), timeZone: timeZone().identifier, source: .manual))
    }
}

public enum DiaryError: Error, Equatable {
    /// No amount, a serving the food doesn't have, or a value outside the API's bounds (`DiaryLimits`).
    case invalidAmount
    /// The dish has less left than the portion, or is marked as finished (task 3.9).
    case exceedsRemainder
    /// The recipe or dish isn't on this device (deleted, or not synced yet).
    case notFound
}

extension Diary {
    /// The newest live diary entry for this food across all synced history on this device; nil if never logged.
    public func lastLoggedEntry(source: DiaryFoodSource, ref: String) async throws -> DiaryEntryData? {
        let customId = source == .custom ? UUID(uuidString: ref) : nil
        return try await engine.items(DiaryEntryEntity.self)
            .filter { item in
                guard item.payload.foodSource?.rawValue == source.rawValue, let entryRef = item.payload.foodRef else {
                    return false
                }
                return customId.map { entryRef.refers(to: $0) } ?? (entryRef == ref)
            }
            .max { ($0.payload.date, $0.id.uuidString) < ($1.payload.date, $1.id.uuidString) }?
            .payload
    }
}
