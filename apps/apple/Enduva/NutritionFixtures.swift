#if DEBUG
    import EnduvaKit
    import Observation
    import SwiftUI

    /// The UI tests' nutrition launch (`-ui-test-nutrition-fixtures`): the diary on an in-memory sync store and an
    /// in-memory server and catalog that start offline, without sign-in or a real server. A fixture-only button
    /// reconnects them, so a test can log offline and watch it sync.
    enum NutritionFixtures {
        static let launchArgument = "-ui-test-nutrition-fixtures"
        /// Together with `launchArgument`: the server answers `consent_required`, as without health-data consent.
        static let noConsentArgument = "-ui-test-nutrition-no-consent"

        nonisolated static let oats = CatalogFood(
            source: .bls, ref: "C133000", locale: .en, name: "Rolled oats", basis: .g,
            nutrients: .init(energyKcal: 372, protein: 13.5, fat: 7, carbohydrate: 58.7),
            servings: [.init(unit: .portion, grams: 40)],
            attribution: .init(
                source: .bls, name: "BLS", publisher: "MRI", licence: "CC BY 4.0", licenceUrl: "", url: "",
                modified: false))

        /// A product Open Food Facts knows by its barcode.
        nonisolated static let crispbread = CatalogFood(
            source: .off, ref: "4006381333931", locale: .en, name: "Crispbread", basis: .g,
            nutrients: .init(energyKcal: 380, protein: 10, fat: 2, carbohydrate: 70), servings: [],
            attribution: .init(
                source: .off, name: "Open Food Facts", publisher: "Open Food Facts", licence: "ODbL", licenceUrl: "",
                url: "", modified: false))

        /// A scanned product with both portion (30 g) and package (500 g) servings, 400 kcal / 100 g.
        nonisolated static let granola = CatalogFood(
            source: .off, ref: "4008400404127", locale: .en, name: "Granola", basis: .g,
            nutrients: .init(energyKcal: 400, protein: 10, fat: 12, carbohydrate: 60),
            servings: [.init(unit: .portion, grams: 30), .init(unit: .package, grams: 500)],
            attribution: .init(
                source: .off, name: "Open Food Facts", publisher: "Open Food Facts", licence: "ODbL", licenceUrl: "",
                url: "", modified: false))

        /// What the fixture's scanner offers: crispbread, granola, and a barcode nobody knows.
        static let barcodes = [crispbread.ref, granola.ref, "96385074"]

        /// Applies every mutation while online; unreachable while offline. Knows whether a weight was sent.
        actor Server: SyncTransport, NutritionRemote {
            var online = false
            var consent = true
            var hasWeight = false
            func connect() { online = true }
            func withdrawConsent() { consent = false }

            func push(_ mutations: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult] {
                guard online else { throw .unavailable }
                if mutations.contains(where: { $0.entity == BodyMetricEntity.key }) { hasWeight = true }
                return mutations.map {
                    SyncResult(
                        mutationId: $0.mutationId, status: .applied, version: ($0.baseVersion ?? 0) + 1, record: nil)
                }
            }
            func pull(cursor: String?, limit _: Int) async throws(SyncTransportError) -> SyncChanges {
                guard online else { throw .unavailable }
                return SyncChanges(changes: [], cursor: cursor ?? "0", hasMore: false)
            }
            func snapshot(page _: String?) async throws(SyncTransportError) -> SyncSnapshotPage {
                throw .unavailable
            }

            func targets(date: String) async throws(NutritionReadError) -> NutritionTargets {
                guard consent else { throw .consentRequired }
                guard online else { throw .unavailable }
                guard hasWeight else { return NutritionTargets(date: date, missing: [.weight]) }
                return NutritionTargets(
                    date: date, missing: [],
                    target: .init(
                        totalKcal: 2400, medicationKcal: 0, bmrKcal: 1700, tdeeKcal: 2040, proteinG: 140,
                        fatG: 80, carbsG: 280, proteinCapped: false,
                        breakdown: .init(
                            bmr: .init(
                                formula: .mifflin_st_jeor, sex: .male, weightKg: 72, heightCm: 178, ageYears: 33,
                                bodyFatPercent: nil),
                            activity: .init(
                                source: .estimate, level: .sedentary, basis: .bmr, basisKcal: 1700, factor: 1.2,
                                addedKcal: 340),
                            goal: .init(goal: .gain, paceKgPerWeek: 0.33, kcal: 360),
                            floor: .init(kcal: 1700, addedKcal: 0))),
                    weightKg: 72)
            }
            func search(_ query: String) async throws(NutritionReadError) -> [FoodSummary] {
                guard online else { throw .unavailable }
                return [oats].filter { $0.name.localizedStandardContains(query) }.map {
                    FoodSummary(
                        source: $0.source, ref: $0.ref, locale: $0.locale, name: $0.name, basis: $0.basis,
                        energyKcal: $0.nutrients.energyKcal)
                }
            }
            func food(source: DiaryFoodSource, ref: String) async throws(NutritionReadError) -> CatalogFood {
                guard online else { throw .unavailable }
                if let food = [RecognitionFixtures.spaghetti, RecognitionFixtures.wholemeal].first(where: {
                    $0.ref == ref
                }) {
                    return food
                }
                guard source == .off else { return oats }
                if let product = [crispbread, granola].first(where: { $0.ref == ref }) { return product }
                throw .notFound
            }
        }

        /// The store, its server and the nutrition model on them.
        @MainActor
        final class Harness {
            let server = Server()
            let model: NutritionModel
            let recognition: RecognitionCenter

            init() {
                let engine: SyncEngine
                do {
                    engine = try SyncEngine(
                        container: SyncEngine.inMemoryContainer(), account: UUID(), transport: server)
                } catch {
                    fatalError("The fixture's in-memory store failed: \(error)")
                }
                // The fixtures keep their dish draft apart from the app's, and start without one.
                let drafts = DishDraftStore(defaults: UserDefaults(suiteName: "enduva.fixtures") ?? .standard)
                drafts.clear()
                model = NutritionModel(
                    diary: Diary(engine: engine), remote: server, sync: { await engine.sync() }, drafts: drafts)
                recognition = RecognitionCenter(
                    nutrition: model, queue: RecognitionQueue(directory: nil),
                    remote: RecognitionFixtures.MockAI(server: server), access: { .allowed })
            }

            func reconnect() async {
                await server.connect()
                await model.refresh()
                await recognition.sendQueued()
            }
        }

        struct DiaryFixtureView: View {
            @State private var harness = Harness()
            private let noConsent = ProcessInfo.processInfo.arguments.contains(NutritionFixtures.noConsentArgument)

            var body: some View {
                NavigationStack {
                    NutritionView(model: harness.model, recognition: harness.recognition)
                        .safeAreaInset(edge: .top) {
                            HStack {
                                Text(verbatim: "pending \(harness.model.pending)").accessibilityIdentifier(
                                    "fixture.pending")
                                Spacer()
                                Button {
                                    Task { await harness.reconnect() }
                                } label: {
                                    Text(verbatim: "Reconnect")
                                }
                                .accessibilityIdentifier("fixture.reconnect")
                            }
                            .font(.caption).padding(.horizontal, 16)
                        }
                }
                .task {
                    if noConsent {
                        await harness.server.withdrawConsent()
                        await harness.model.refresh()
                    }
                }
            }
        }
    }
#endif
