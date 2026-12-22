import EnduvaAPIClient
import Foundation

/// Why a nutrition read failed.
public enum NutritionReadError: Error, Equatable, Sendable {
    /// `403 consent_required`: the health-data consent isn't given.
    case consentRequired
    /// The food doesn't exist (any more).
    case notFound
    /// Offline, signed out or an unexpected answer: worth a retry later.
    case unavailable
}

/// What the diary reads only online: the day's targets and the food catalog. A protocol, so tests and fixtures can
/// answer without a server.
public protocol NutritionRemote: Sendable {
    /// `GET /v1/nutrition/targets?date=`.
    func targets(date: String) async throws(NutritionReadError) -> NutritionTargets
    /// `GET /v1/foods?q=`: the best matches across the datasets.
    func search(_ query: String) async throws(NutritionReadError) -> [FoodSummary]
    /// `GET /v1/foods/{source}/{ref}`: the food with every nutrient and its servings.
    func food(source: DiaryFoodSource, ref: String) async throws(NutritionReadError) -> CatalogFood
    /// `POST /v1/ai/nutrition/dish-titles`: the AI's name for a dish of these foods, or the server's plain fallback
    /// (#675). Nil when unreachable; the caller then uses `DishCombine.fallbackTitle`.
    func dishTitle(names: [String]) async -> String?
}

extension NutritionRemote {
    /// No AI suggestion (fixtures, tests): the caller's fallback.
    public func dishTitle(names _: [String]) async -> String? { nil }
}

/// `NutritionRemote` over the API.
public struct APINutritionSource: NutritionRemote {
    private let client: Client
    private let locale: Components.Schemas.FoodLocale

    public init(client: Client, language: String? = Locale.current.language.languageCode?.identifier) {
        self.client = client
        locale = language == "de" ? .de : .en
    }

    public func targets(date: String) async throws(NutritionReadError) -> NutritionTargets {
        let output: Operations.getNutritionTargets.Output
        do { output = try await client.getNutritionTargets(query: .init(date: date)) } catch { throw .unavailable }
        switch output {
        case .ok(let ok):
            guard case .json(let targets) = ok.body else { throw .unavailable }
            return targets
        case .forbidden: throw .consentRequired
        default: throw .unavailable
        }
    }

    public func search(_ query: String) async throws(NutritionReadError) -> [FoodSummary] {
        let trimmed = String(query.trimmingCharacters(in: .whitespacesAndNewlines).prefix(100))
        guard !trimmed.isEmpty else { return [] }
        let output: Operations.searchFoods.Output
        do {
            output = try await client.searchFoods(query: .init(q: trimmed, locale: locale, limit: 25))
        } catch {
            throw .unavailable
        }
        guard case .ok(let ok) = output, case .json(let result) = ok.body else { throw .unavailable }
        return result.items
    }

    public func dishTitle(names: [String]) async -> String? {
        let names = names.prefix(DishCombine.maxEntries).map { String($0.prefix(200)) }.filter { !$0.isEmpty }
        guard !names.isEmpty,
            let output = try? await client.suggestDishTitle(body: .json(.init(names: Array(names)))),
            case .ok(let ok) = output, case .json(let suggestion) = ok.body
        else { return nil }
        return suggestion.title
    }

    public func food(source: DiaryFoodSource, ref: String) async throws(NutritionReadError) -> CatalogFood {
        guard let catalog = Components.Schemas.FoodSource(rawValue: source.rawValue) else { throw .notFound }
        let output: Operations.getFood.Output
        do {
            output = try await client.getFood(path: .init(source: catalog, ref: ref), query: .init(locale: locale))
        } catch {
            throw .unavailable
        }
        switch output {
        case .ok(let ok):
            guard case .json(let food) = ok.body else { throw .unavailable }
            return food
        case .notFound: throw .notFound
        default: throw .unavailable
        }
    }
}
