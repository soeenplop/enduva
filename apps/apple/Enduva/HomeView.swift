import EnduvaKit
import SwiftUI

/// Today, after the Stitch "Enduva Nordic — iPhone App" screen (#674): the date header with the Apple Health sync and
/// the avatar, then form and weekly goal, today's endurance and strength sessions of the plan, today's nutrition and
/// the recent sessions, from what the other tabs already read. Health data shows only with the consent; the plan holds
/// none, so its cards show without it.
struct HomeView: View {
    /// What the tab reads, each bound to the session it was built for.
    struct Sources {
        var trainingLoad: @MainActor () async throws -> TrainingLoadSnapshot
        var planWeek: @MainActor (_ monday: String) async throws -> PlanWeek
        var nutrition: @MainActor () async -> HomeNutrition?
    }

    /// Where the cards lead.
    struct Links {
        var training: () -> Void
        var nutrition: () -> Void
        var planCalendar: () -> AnyView
    }

    let name: String?
    let email: String
    let openProfile: () -> Void
    var sources: Sources?
    var links: Links?
    var consents: ConsentsModel?
    var activities: [SyncItem<ActivityData>] = []
    var workouts: [LoggedWorkout] = []
    /// The last Apple Health catch-up of this device.
    var lastSync: Date?
    /// Whether the diary is set up; on a cold launch it comes after the tab first appears, so nutrition loads then.
    var nutritionReady = false

    @State private var training = HomeLoad<TrainingLoadSnapshot>.loading
    /// When the training load last loaded; it covers a year, so appearing again reads it only once it is stale.
    @State private var trainingLoadedAt: Date?
    @State private var plan = HomeLoad<PlanWeek>.loading
    @State private var nutrition = HomeLoad<HomeNutrition>.loading

    private var calendar: Calendar { .current }
    private var today: String { PlanDays.localDay(.now, calendar: calendar) }
    private var health: Bool { consents?.isGranted(.health_data) ?? true }

    var body: some View {
        NavigationStack {
            CardPage {
                header
                let monday = PlanDays.monday(of: today)
                HomeFormCard(
                    training: health ? training : .consentRequired, plan: plan.value, monday: monday, today: today,
                    calendar: calendar, consents: consents, open: links?.training)
                HomeSessionCard(kind: .endurance, plan: plan, today: today, planCalendar: links?.planCalendar)
                HomeSessionCard(kind: .strength, plan: plan, today: today, planCalendar: links?.planCalendar)
                HomeNutritionCard(
                    nutrition: health ? nutrition : .consentRequired, consents: consents, open: links?.nutrition)
                HomeRecentCard(
                    sessions: health ? HomeRecent.merge(activities, workouts) : nil, consents: consents,
                    open: links?.training)
            }
            .refreshable { await load(force: true) }
            .onAppear { Task { await load(force: false) } }
            .onChange(of: nutritionReady) { _, ready in
                if ready { Task { await loadNutrition() } }
            }
            .toolbar(.hidden, for: .navigationBar)
        }
    }

    private var header: some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 2) {
                let day = Date.now.formatted(.dateTime.weekday(.wide).day().month(.abbreviated))
                Text("home.dateLine \(day) \(Self.week(of: .now))")
                    .font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
                PageTitle(text: "tab.today")
                if let lastSync {
                    StatusBadge(text: "home.sync \(lastSync.formatted(date: .omitted, time: .shortened))")
                        .accessibilityIdentifier("home.sync")
                }
            }
            Spacer()
            Button(action: openProfile) { InitialsAvatar(name: name, email: email) }
                .accessibilityLabel(Text("home.openProfile"))
        }
    }

    /// Reads the training load, this week's plan and today's nutrition at once; a failed read keeps what is shown.
    /// Without the health-data consent only the plan is read. The training load only when `force`d (pull to refresh)
    /// or stale.
    private func load(force: Bool) async {
        guard let sources else { return }
        let monday = PlanDays.monday(of: today)
        let health = health
        let readTraining = health && (force || TodayOverview.needsReload(loadedAt: trainingLoadedAt, now: .now))
        async let trainingResult = readTraining ? HomeLoad.of { try await sources.trainingLoad() } : nil
        async let planResult = HomeLoad.of { try await sources.planWeek(monday) }
        async let nutritionResult = health ? sources.nutrition() : nil
        let (newTraining, newPlan, newNutrition) = await (trainingResult, planResult, nutritionResult)
        if let newTraining {
            training = training.replaced(by: newTraining)
            trainingLoadedAt = newTraining.value == nil ? trainingLoadedAt : .now
        }
        if let newPlan { plan = plan.replaced(by: newPlan) }
        // Nil while the diary isn't set up yet (e.g. the account is still loading): it stays loading.
        if let newNutrition { nutrition = .loaded(newNutrition) }
    }

    /// Reads today's nutrition once the diary is set up.
    private func loadNutrition() async {
        guard health, let sources, let newNutrition = await sources.nutrition() else { return }
        nutrition = .loaded(newNutrition)
    }

    /// The ISO 8601 week number ("KW"), the same in every locale.
    static func week(of date: Date) -> Int {
        Calendar(identifier: .iso8601).component(.weekOfYear, from: date)
    }
}

/// A card's data: loading, loaded, failed, or hidden by the server for want of the health-data consent.
enum HomeLoad<Value> {
    case loading
    case loaded(Value)
    case failed
    case consentRequired

    var value: Value? {
        if case .loaded(let value) = self { value } else { nil }
    }

    /// The outcome of `read`; nil when it was cancelled (e.g. an account switch), so what is shown stays. The training
    /// load says when the server refused it for want of the health-data consent.
    @MainActor static func of(_ read: @MainActor () async throws -> Value) async -> HomeLoad? {
        do {
            return .loaded(try await read())
        } catch is CancellationError {
            return nil
        } catch let error as TrainingLoadUnavailable where error.consentRequired {
            return .consentRequired
        } catch {
            return .failed
        }
    }

    /// A failure keeps a value already shown; anything else replaces it.
    func replaced(by next: HomeLoad) -> HomeLoad {
        if case .failed = next, case .loaded = self { return self }
        return next
    }
}

#Preview {
    HomeView(name: "Alex Example", email: "alex@example.com", openProfile: {})
}
