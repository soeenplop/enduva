#if DEBUG
    import EnduvaKit
    import Foundation

    /// The UI tests' mocked AI for meal recognition, on the nutrition fixture's server: offline while the server is,
    /// "pending" on the first poll, then two items (one with two catalog matches, one with only the AI estimate) and
    /// one question; answering it adds a third item. A description with "Chili" gets a dish (#612) eaten half, and bread.
    enum RecognitionFixtures {
        nonisolated static let spaghetti = food(ref: "E100", name: "Spaghetti, cooked", kcal: 150)
        nonisolated static let wholemeal = food(ref: "E200", name: "Wholemeal spaghetti, cooked", kcal: 140)

        nonisolated static func food(ref: String, name: String, kcal: Double) -> CatalogFood {
            CatalogFood(
                source: .bls, ref: ref, locale: .en, name: name, basis: .g,
                nutrients: .init(energyKcal: kcal, protein: 5, fat: 1, carbohydrate: 30), servings: [],
                attribution: .init(
                    source: .bls, name: "BLS", publisher: "MRI", licence: "CC BY 4.0", licenceUrl: "", url: "",
                    modified: false))
        }

        actor MockAI: RecognitionRemote {
            private let server: NutritionFixtures.Server
            private var polls: [String: Int] = [:]
            private var answered: Set<String> = []
            private var dishes: Set<String> = []

            init(server: NutritionFixtures.Server) { self.server = server }

            func start(id: UUID, text: String?, photo _: Data?) async throws(RecognitionProblem) -> AiRecognition {
                guard await server.online else { throw .unavailable }
                let id = id.uuidString.lowercased()
                polls[id] = polls[id] ?? 0
                if text?.contains("Chili") == true { dishes.insert(id) }
                return Self.recognition(id, status: .pending, refined: false)
            }

            func recognition(_ id: String) async throws(RecognitionProblem) -> AiRecognition {
                guard await server.online else { throw .unavailable }
                guard let count = polls[id] else { throw .notFound }
                polls[id] = count + 1
                if dishes.contains(id) { return Self.chili(id, status: count == 0 ? .pending : .ready) }
                return Self.recognition(id, status: count == 0 ? .pending : .ready, refined: answered.contains(id))
            }

            func answer(_ id: String, _: [AiRecognitionAnswer]) async throws(RecognitionProblem) -> AiRecognition {
                guard await server.online else { throw .unavailable }
                answered.insert(id)
                polls[id] = 0
                return Self.recognition(id, status: .pending, refined: false)
            }

            static func recognition(_ id: String, status: AiRecognition.statusPayload, refined: Bool) -> AiRecognition {
                var items = [
                    item(
                        "1", "Spaghetti", grams: 350, kcal: 560,
                        matches: [match(spaghetti), match(wholemeal)]),
                    item(
                        "2", "Side salad", grams: 100, kcal: 40,
                        matches: [.init(source: .ai_estimate, name: "Side salad", basis: .g, energyKcal: 40)]),
                ]
                if refined {
                    items.append(
                        item(
                            "3", "Parmesan", grams: 10, kcal: 40,
                            matches: [.init(source: .ai_estimate, name: "Parmesan", basis: .g, energyKcal: 400)]))
                }
                return AiRecognition(
                    id: id, status: status, source: .ai_text, text: "Spaghetti with salad",
                    items: status == .ready ? items : [],
                    questions: [.init(id: "q1", text: "Was there cheese on the pasta?", options: ["Yes", "No"])],
                    answers: [], refined: refined, answerable: status == .ready && !refined, createdAt: .now)
            }

            /// A pot of chili (700 kcal), half of it eaten, and bread on the side; no questions.
            static func chili(_ id: String, status: AiRecognition.statusPayload) -> AiRecognition {
                let estimate = { (name: String, kcal: Double) in
                    [AiRecognitionMatch(source: .ai_estimate, name: name, basis: .g, energyKcal: kcal)]
                }
                let items = [
                    item("c1", "Minced beef", grams: 200, kcal: 500, matches: estimate("Minced beef", 250)),
                    item("c2", "Kidney beans", grams: 200, kcal: 200, matches: estimate("Kidney beans", 100)),
                    item("c3", "Bread", grams: 50, kcal: 130, matches: estimate("Bread", 260)),
                ]
                return AiRecognition(
                    id: id, status: status, source: .ai_text, text: "Chili with bread",
                    items: status == .ready ? items : [],
                    dishes: status == .ready
                        ? [.init(id: "d1", name: "Chili con carne", eatenFraction: 0.5, itemIds: ["c1", "c2"])] : [],
                    questions: [], answers: [], refined: false, answerable: false, createdAt: .now)
            }

            static func item(_ id: String, _ name: String, grams: Double, kcal: Double, matches: [AiRecognitionMatch])
                -> AiRecognitionItem
            {
                AiRecognitionItem(
                    id: id, name: name, searchTerm: name, grams: grams, confidence: .medium,
                    nutrients: .init(energyKcal: kcal), matches: matches)
            }

            static func match(_ food: CatalogFood) -> AiRecognitionMatch {
                AiRecognitionMatch(
                    source: .bls, ref: food.ref, name: food.name, basis: .g, energyKcal: food.nutrients.energyKcal,
                    protein: food.nutrients.protein, carbohydrate: food.nutrients.carbohydrate,
                    fat: food.nutrients.fat)
            }
        }
    }
#endif
