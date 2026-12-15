import EnduvaKit
import Foundation
import Observation

/// The nutrition screens' state: one day of the diary, its targets, and the foods to log. Every change is written to
/// the sync store first (offline-first, ADR-0004), shown at once, and then sent with a sync that doesn't block the UI.
@MainActor @Observable
final class NutritionModel {
    enum Targets: Equatable {
        case loading
        case loaded(NutritionTargets)
        /// Reading them needs a connection.
        case unavailable
    }

    /// What a scanned barcode found in the catalog.
    enum BarcodeLookup: Equatable {
        case found(LoggableFood)
        case notFound
        /// Offline, or the catalog couldn't reach Open Food Facts.
        case unavailable
    }

    /// The day shown, `YYYY-MM-DD`.
    private(set) var date: String
    private(set) var day: DiaryDay
    private(set) var targets = Targets.loading
    private(set) var recents: [LoggableFood] = []
    private(set) var favourites: [SyncItem<FavouriteFoodData>] = []
    private(set) var customFoods: [SyncItem<CustomFoodData>] = []
    private(set) var recipes: [SyncItem<RecipeData>] = []
    /// Dishes with something left, newest cooked first (task 3.9).
    private(set) var leftovers: [DishState] = []
    /// No health-data consent: the server refused a read (`consent_required`) or the sync stopped before sending
    /// diary rows. The diary shows a hint to the consent screen.
    private(set) var consentRequired = false
    /// Changes waiting to be sent.
    private(set) var pending = 0
    /// A change the store refused; shown until the next one succeeds.
    private(set) var failed = false
    /// Diary changes the server didn't take (conflict, rejected, expired): the local version was replaced by the
    /// server's, so the user is told until they dismiss it.
    private(set) var notices: [SyncNotice] = []
    /// The latest weight this device has, for the profile and the diary's toolbar.
    private(set) var latestWeight: BodyMetricData?
    /// The foods of the day's entries as this device knows them, by `LoggableFood.id`, for their pictures and details.
    private(set) var entryFoods: [String: LoggableFood] = [:]

    @ObservationIgnored let diary: Diary
    /// The recipe or dish being created or edited and not saved yet (#663).
    @ObservationIgnored let drafts: DishDraftStore
    @ObservationIgnored private let remote: any NutritionRemote
    /// Sends the outbox and pulls; nil when no sync ran (e.g. signed out).
    @ObservationIgnored private let sync: @MainActor () async -> SyncOutcome?
    /// Writes the diary to Apple Health and reads weights from it; nil without Health (fixtures).
    @ObservationIgnored private let health: HealthNutritionSync?
    /// Sends Apple Health's daily active energy for a goal that measures it (#496); nil without Health (fixtures).
    @ObservationIgnored private let activeEnergy: HealthActiveEnergySync?
    /// Catalog foods read this session, by `LoggableFood.id`, so an edit can recompute from the food.
    @ObservationIgnored private var foods: [String: LoggableFood] = [:]
    /// Catalog reads in flight, by `source/ref`, so a thumbnail and an open entry share one request.
    @ObservationIgnored private var foodLoads: [String: Task<LoggableFood?, Never>] = [:]

    init(
        diary: Diary, remote: any NutritionRemote, sync: @escaping @MainActor () async -> SyncOutcome?,
        health: HealthNutritionSync? = nil, activeEnergy: HealthActiveEnergySync? = nil,
        drafts: DishDraftStore = DishDraftStore()
    ) {
        self.diary = diary
        self.drafts = drafts
        self.remote = remote
        self.sync = sync
        self.health = health
        self.activeEnergy = activeEnergy
        date = diary.today
        day = DiaryDay(date: diary.today, entries: [], water: [])
    }

    var isToday: Bool { date == diary.today }

    /// Reads what this device has: the day, recents, favourites and custom foods.
    func load() async {
        let date = date
        if let day = try? await diary.day(date), date == self.date { self.day = day }
        await loadEntryFoods()
        recents = (try? await diary.recents()) ?? []
        favourites = (try? await diary.favourites()) ?? []
        customFoods = (try? await diary.customFoods()) ?? []
        recipes = (try? await diary.recipes()) ?? []
        leftovers = (try? await diary.leftovers()) ?? []
        pending = (try? await diary.pendingCount()) ?? 0
        notices = (try? await diary.notices()) ?? []
        await loadWeight()
    }

    func loadWeight() async { latestWeight = try? await diary.latestWeight() }

    func dismiss(_ notice: SyncNotice) async {
        try? await diary.dismiss(notice)
        notices = (try? await diary.notices()) ?? []
    }

    /// Syncs, brings Apple Health in step, sends its active energy, shows what the server has (e.g. entries made on the
    /// web) and reads the day's targets.
    func refresh() async {
        let outcome = await sync()
        if outcome == .consentRequired { consentRequired = true } else if outcome == .synced { consentRequired = false }
        await health?.run()
        await activeEnergy?.run()
        await load()
        await loadTargets()
        await fetchEntryFoods()
    }

    func loadTargets() async {
        let date = date
        do {
            let targets = try await remote.targets(date: date)
            guard date == self.date else { return }
            self.targets = .loaded(targets)
        } catch .consentRequired {
            consentRequired = true
            if date == self.date { targets = .unavailable }
        } catch {
            if date == self.date { targets = .unavailable }
        }
    }

    func show(_ date: String) async {
        guard date != self.date else { return }
        self.date = date
        day = DiaryDay(date: date, entries: [], water: [])
        targets = .loading
        await load()
        await loadTargets()
        await fetchEntryFoods()
    }

    func move(by days: Int) async { await show(DiaryMath.addDays(date, days)) }

    // MARK: Foods

    /// The catalog's matches; nil while offline.
    func search(_ query: String) async -> [FoodSummary]? {
        do {
            return try await remote.search(query)
        } catch .consentRequired {
            consentRequired = true
            return nil
        } catch {
            return nil
        }
    }

    /// The food to log: read from the catalog while online (with its servings), else what this device knows of it.
    func food(source: DiaryFoodSource, ref: String) async -> LoggableFood? {
        let key = "\(source.rawValue)/\(ref)"
        if let food = foods[key] { return food }
        if source != .custom, let food = await catalogFood(key: key, source: source, ref: ref) { return food }
        return try? await diary.localFood(source: source, ref: ref)
    }

    /// One catalog read per food at a time; a failed read is forgotten, so the next call retries.
    private func catalogFood(key: String, source: DiaryFoodSource, ref: String) async -> LoggableFood? {
        if let pending = foodLoads[key] { return await pending.value }
        let remote = remote
        let load = Task { () -> LoggableFood? in
            (try? await remote.food(source: source, ref: ref)).map(LoggableFood.init(catalog:))
        }
        foodLoads[key] = load
        let food = await load.value
        foodLoads[key] = nil
        if let food {
            foods[key] = food
            await diary.foods.remember(food)
        }
        return food
    }

    /// The food an entry shows with its picture: as this device knows it, else the entry's own name. Nil for a
    /// quick-add or a dish portion.
    func entryFood(_ entry: DiaryEntryData) -> LoggableFood? {
        LoggableFood(entry: entry).map { entryFoods[$0.id] ?? $0 }
    }

    private func loadEntryFoods() async {
        var found: [String: LoggableFood] = [:]
        for entry in day.entries {
            if let food = await diary.entryFood(entry.payload) { found[food.id] = food }
        }
        entryFoods = found
    }

    /// Reads the day's Open Food Facts foods from the catalog once a session, for their photos; offline they keep what
    /// the device knows (the illustration).
    private func fetchEntryFoods() async {
        for food in entryFoods.values where food.source == .off && foods[food.id] == nil {
            _ = await self.food(source: .off, ref: food.ref)
            if let fresh = foods[food.id] { entryFoods[food.id] = fresh }
        }
    }

    /// Looks a scanned barcode up in the catalog (Open Food Facts through the API).
    func lookUp(barcode: String) async -> BarcodeLookup {
        do {
            let food = LoggableFood(catalog: try await remote.food(source: .off, ref: barcode))
            foods["\(food.source.rawValue)/\(food.ref)"] = food
            await diary.foods.remember(food)
            return .found(food)
        } catch .notFound {
            return .notFound
        } catch .consentRequired {
            consentRequired = true
            return .unavailable
        } catch {
            return .unavailable
        }
    }

    func isFavourite(_ food: LoggableFood) -> Bool {
        favourites.contains { $0.payload.foodSource == food.source && $0.payload.foodRef == food.ref }
    }

    /// The newest diary entry for this food on this device; nil if never logged.
    func lastLoggedEntry(source: DiaryFoodSource, ref: String) async -> DiaryEntryData? {
        try? await diary.lastLoggedEntry(source: source, ref: ref)
    }

    // MARK: Changes

    func log(
        _ food: LoggableFood, _ portion: Portion, meal: DiaryMeal, via: DiaryEntrySource = .manual
    ) async -> Bool {
        await change { [date] in try await $0.log(food, portion, meal: meal, date: date, via: via) }
    }

    func quickAdd(name: String?, nutrients: DiaryNutrients, meal: DiaryMeal) async -> Bool {
        await change { [date] in try await $0.quickAdd(name: name, nutrients: nutrients, meal: meal, date: date) }
    }

    /// Changes a logged food's meal and portion; a new amount is recomputed from the food when it can be read.
    func edit(_ entry: SyncItem<DiaryEntryData>, meal: DiaryMeal, portion: Portion?) async -> Bool {
        var food: LoggableFood?
        if portion != Portion(entry: entry.payload), let source = entry.payload.foodSource,
            let ref = entry.payload.foodRef, let foodSource = DiaryFoodSource(rawValue: source.rawValue)
        {
            food = foodSource == .custom ? try? await diary.localFood(source: foodSource, ref: ref) : nil
            if food == nil, foodSource != .custom, let catalog = try? await remote.food(source: foodSource, ref: ref) {
                food = LoggableFood(catalog: catalog)
            }
        }
        return await change { [food] in try await $0.edit(entry.id, meal: meal, portion: portion, food: food) }
    }

    func correctIngredients(
        _ ingredients: [DishIngredient], dish: DishState, entry: SyncItem<DiaryEntryData>, meal: DiaryMeal
    ) async -> Bool {
        await change { try await $0.correctIngredients(ingredients, dish: dish, entry: entry, meal: meal) }
    }

    func editQuickAdd(_ entry: SyncItem<DiaryEntryData>, name: String?, nutrients: DiaryNutrients, meal: DiaryMeal)
        async -> Bool
    {
        await change { try await $0.editQuickAdd(entry.id, name: name, nutrients: nutrients, meal: meal) }
    }

    /// Logs the confirmed items and dishes of an AI recognition (`RecognitionCenter`).
    func logRecognized(
        _ recognition: AiRecognition, _ entries: [RecognizedEntry], dishes: [RecognizedDish], target: RecognitionTarget
    ) async -> Bool {
        await change {
            try await $0.logRecognized(
                recognitionId: recognition.id, refined: recognition.refined, entries, dishes: dishes, target: target)
        }
    }

    func delete(_ entry: SyncItem<DiaryEntryData>) async -> Bool { await change { try await $0.delete(entry.id) } }

    func addWater(ml: Double) async -> Bool { await change { [date] in try await $0.addWater(ml: ml, date: date) } }

    func deleteWater(_ id: UUID) async -> Bool { await change { try await $0.deleteWater(id) } }

    func saveCustomFood(_ id: UUID?, _ food: CustomFoodData) async -> Bool {
        await change { try await $0.saveCustomFood(id, food) }
    }

    func deleteCustomFood(_ id: UUID) async -> Bool { await change { try await $0.deleteCustomFood(id) } }

    func toggleFavourite(_ food: LoggableFood) async -> Bool { await change { try await $0.toggleFavourite(food) } }

    /// Logs a weight; the sync after it reads the targets again, as a missing weight may have been all they lacked.
    func logWeight(kg: Double) async -> Bool { await change { try await $0.logWeight(kg: kg) } }

    // MARK: Recipes and dishes

    func dish(_ id: UUID) async -> DishState? { try? await diary.dish(id) }

    func saveRecipe(_ id: UUID?, _ recipe: RecipeData) async -> Bool {
        await change { try await $0.saveRecipe(id, recipe) }
    }

    func deleteRecipe(_ id: UUID) async -> Bool { await change { try await $0.deleteRecipe(id) } }

    /// Cooks the recipe on the day shown; returns the new dish.
    func cook(_ recipeId: UUID, servings: Double?, totalGrams: Double?) async -> UUID? {
        await produce { [date] in
            try await $0.cook(recipeId, cookedOn: date, servings: servings, totalGrams: totalGrams)
        }
    }

    /// Creates a dish cooked without a recipe; returns it.
    func createDish(_ dish: DishData) async -> UUID? { await produce { try await $0.saveDish(nil, dish) } }

    func saveDish(_ id: UUID, _ dish: DishData) async -> Bool { await change { try await $0.saveDish(id, dish) } }

    func logPortion(_ dishId: UUID, _ portion: DishPortion, meal: DiaryMeal) async -> Bool {
        await change { [date] in try await $0.logPortion(dishId, portion, meal: meal, date: date) }
    }

    func logRest(_ dishId: UUID, meal: DiaryMeal) async -> Bool {
        await change { [date] in try await $0.logRest(dishId, meal: meal, date: date) }
    }

    func finishDish(_ id: UUID) async -> Bool { await change { try await $0.finishDish(id) } }

    func saveDishAsNewRecipe(_ dishId: UUID, name: String) async -> Bool {
        await change { try await $0.saveDishAsNewRecipe(dishId, name: name) }
    }

    func updateRecipe(fromDish dishId: UUID) async -> Bool {
        await change { try await $0.updateRecipe(fromDish: dishId) }
    }

    /// Writes one change and shows it; the sync runs after, so the UI never waits for the network.
    private func change(_ write: @escaping (Diary) async throws -> some Any) async -> Bool {
        await produce(write) != nil
    }

    /// `change` that returns what the write returned; nil when the store refused it.
    private func produce<T>(_ write: @escaping (Diary) async throws -> T) async -> T? {
        var result: T?
        do {
            result = try await write(diary)
            failed = false
        } catch {
            failed = true
        }
        await load()
        Task { await refresh() }
        return result
    }
}
