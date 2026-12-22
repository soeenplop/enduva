import EnduvaKit
import HealthKit
import SwiftUI

/// The signed-in app: the design's four tabs. Training lists the activities, Nutrition is the diary and the profile
/// has its features. Loads the profile once for all tabs and shows onboarding first while it isn't done.
struct MainView: View {
    enum Tab: Hashable { case today, training, nutrition, profile }

    let auth: AuthModel
    let email: String

    @State private var tab = Tab.today
    @State private var result: ProfileResult?
    let consents: ConsentsModel
    let healthSync: HealthSyncController
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        let session = auth.sessionId
        TabView(selection: $tab) {
            SwiftUI.Tab("tab.today", systemImage: "calendar", value: Tab.today) {
                homeTab { tab = $0 }
            }
            SwiftUI.Tab("tab.training", systemImage: "figure.run", value: Tab.training) {
                NavigationStack {
                    ActivityListView(
                        activities: healthSync.activities, refresh: refreshActivities, loadDetail: loadDetail,
                        save: { await healthSync.updateActivity(id: $0, $1, auth: auth) },
                        delete: { await healthSync.deleteActivity(id: $0, auth: auth) },
                        loadTrainingLoad: loadTrainingLoad, activitySyncs: healthSync.activitySyncs,
                        loadVo2max: loadVo2max, analysis: analysisRequests,
                        overallAnalysis: {
                            let session = auth.sessionId
                            return AnyView(
                                OverallAnalysisView(
                                    model: OverallAnalysisModel(requests: overallAnalysisRequests(forSession: session)),
                                    consents: consents
                                ).id(session))
                        },
                        consents: consents,
                        plan: { planCalendar(day: nil) },
                        weeklySummary: weeklySummaryScreen,
                        strength: healthSync.strength.map { model in
                            { AnyView(StrengthView(model: model, analysis: workoutAnalysisRequests)) }
                        },
                        healthImport: { HealthImportView(auth: auth, consents: consents, healthSync: healthSync) })
                }
                .id(auth.sessionId)
            }
            SwiftUI.Tab("tab.nutrition", systemImage: "fork.knife", value: Tab.nutrition) {
                NavigationStack {
                    if let nutrition = healthSync.nutrition {
                        NutritionView(
                            waterTarget: profile?.preferences?.waterMl ?? 0,
                            imperial: profile?.preferences?.units == .imperial,
                            model: nutrition, recognition: healthSync.recognition,
                            consentScreen: { AnyView(ConsentsView(model: consents)) },
                            coach: {
                                let session = auth.sessionId
                                return AnyView(
                                    CoachChatView(
                                        model: CoachChatModel(
                                            requests: coachRequests(forSession: session),
                                            changed: {
                                                await nutrition.refresh()
                                                await healthSync.strength?.refresh()
                                                await healthSync.syncActivities(auth: auth)
                                            }),
                                        nutrition: nutrition, strength: healthSync.strength,
                                        training: coachTraining, workoutAnalysis: workoutAnalysisRequests,
                                        consents: consents
                                    ).id(session))
                            })
                    } else {
                        ProgressView()
                    }
                }
            }
            SwiftUI.Tab("profile.title", systemImage: "person", value: Tab.profile) {
                ProfileView(
                    auth: auth, email: email, result: result, consents: consents, healthSync: healthSync, reload: load
                ) { tab = .training }
            }
        }
        .environment(
            \.routePreview,
            RoutePreviewSource(
                session: session, revision: healthSync.activitySyncs, enabled: consents.allowsUse(.health_data)
            ) { id in
                guard consents.allowsUse(.health_data) else { return [] }
                let source = APIActivityDetailSource(client: auth.sessionClient(forSession: session))
                return try await source.routeSegments(activityId: id)
            }
        )
        .environment(\.trainingLoadSyncs, healthSync.activitySyncs)
        .environment(
            \.locale, profile?.localeChosen == true ? Locale(identifier: profile?.locale.rawValue ?? "en") : .current
        )
        .task(id: deviceReport) { await reportDevice() }
        .task {
            await healthSync.bindWorkoutSchedule(auth: auth)
            await load()
        }
        // A withdrawn consent deletes the meal recognitions not sent yet, with their photos; once the consents are
        // confirmed, the ones waiting are sent.
        .onChange(of: consents.recognitionAccess(sessionActive: true)) { _, _ in
            Task { await healthSync.recognition?.sendQueued() }
        }
        // Without the health-data consent the server hides body data such as the height (#516); the views show it only
        // while the consent is granted (HealthDataGate), and the profile is read again when the consent changes.
        .onChange(of: consents.isGranted(.health_data)) { _, _ in
            Task { await reloadProfile() }
        }
        .onChange(of: auth.sessionId) { _, _ in
            // Another account's widget snapshot goes at once, before the next account's setup, which may fail.
            healthSync.nutritionWidget.prepare(for: auth.accountId)
            Task { await healthSync.invalidate() }
            Task { await healthSync.bindWorkoutSchedule(auth: auth) }
        }
        .onDisappear {
            Task { await healthSync.invalidate() }
        }
        // The nutrition widgets open the diary on today.
        .onOpenURL { url in
            guard url == NutritionWidgetSnapshot.diaryURL else { return }
            tab = .nutrition
            guard let nutrition = healthSync.nutrition else { return }
            Task { await nutrition.show(nutrition.diary.today) }
        }
        .task { await observeHealthPreferences() }
        .onChange(of: scenePhase) { _, newPhase in
            if newPhase == .background { Task { await healthSync.nutrition?.publishWidget() } }
            guard newPhase == .active else { return }
            Task { await healthSync.catchUpIfEligible(auth: auth, consents: consents) }
            Task { await healthSync.syncWorkoutSchedule(auth: auth) }
        }
        .fullScreenCover(isPresented: .constant(onboarding != nil)) {
            if let (profile, etag) = onboarding {
                OnboardingView(
                    auth: auth, consents: consents, healthSync: healthSync, etag: etag,
                    onDone: { Task { await load() } },
                    answers: OnboardingModel(profile: profile))
            }
        }
    }

    private var profile: Profile? {
        guard case .loaded(let profile, _) = result else { return nil }
        return profile
    }

    /// The loaded profile while onboarding isn't done.
    private var onboarding: (Profile, String)? {
        guard case .loaded(let profile, let etag) = result, profile.onboardingCompletedAt == nil else { return nil }
        return (profile, etag)
    }

    /// An activity's server detail (stream preview and training load), read on the signed-in session.
    private func loadDetail(_ id: UUID) async throws -> ActivityServerDetail? {
        try await APIActivityDetailSource(client: auth.sessionClient()).detail(activityId: id)
    }

    /// The training load from the server, read on the session current at the start; a stale result is dropped.
    private func loadTrainingLoad() async throws -> TrainingLoadSnapshot {
        let session = auth.sessionId
        let snapshot = try await APITrainingLoadSource(client: auth.sessionClient(forSession: session))
            .snapshot(today: .now, calendar: .current)
        guard auth.isSessionActive(session) else { throw CancellationError() }
        return snapshot
    }

    /// The activity detail's AI analysis, read and requested on the session current at the start; a stale result is
    /// dropped.
    private var analysisRequests: ActivityAnalysisCard.Requests {
        ActivityAnalysisCard.Requests(
            fetch: { id in try await onAnalysisSession { try await $0.analysis(activityId: id) } },
            regenerate: { id in try await onAnalysisSession { try await $0.regenerate(activityId: id) } },
            consents: consents)
    }

    /// A finished workout's AI analysis (#520), read and requested like the activity's.
    private var workoutAnalysisRequests: ActivityAnalysisCard.Requests {
        ActivityAnalysisCard.Requests(
            fetch: { id in try await onWorkoutAnalysisSession { try await $0.analysis(workoutId: id) } },
            regenerate: { id in try await onWorkoutAnalysisSession { try await $0.regenerate(workoutId: id) } },
            consents: consents)
    }

    private func onAnalysisSession(
        _ request: (APIActivityAnalysisSource) async throws -> ActivityAnalysisStatus
    ) async throws -> ActivityAnalysisStatus {
        let session = auth.sessionId
        let result = try await request(APIActivityAnalysisSource(client: auth.sessionClient(forSession: session)))
        guard auth.isSessionActive(session) else { throw CancellationError() }
        return result
    }

    private func onWorkoutAnalysisSession(
        _ request: (APIWorkoutAnalysisSource) async throws -> ActivityAnalysisStatus
    ) async throws -> ActivityAnalysisStatus {
        let session = auth.sessionId
        let result = try await request(APIWorkoutAnalysisSource(client: auth.sessionClient(forSession: session)))
        guard auth.isSessionActive(session) else { throw CancellationError() }
        return result
    }

    /// The overall AI analysis, bound to `session` at model creation so a direct account switch cannot reuse an old
    /// model's view or issue requests under the replacement account.
    private func overallAnalysisRequests(forSession session: UUID) -> OverallAnalysisModel.Requests {
        let source = APIOverallAnalysisSource(client: auth.sessionClient(forSession: session))
        return OverallAnalysisModel.Requests(
            history: { try await source.history() },
            version: { id in try await source.version(id: id) },
            generate: { try await source.generate() }
        ).bound(to: session, isActive: { auth.isSessionActive($0) })
    }

    /// The coach chat, bound to `session` like the overall analysis. Its client waits as long as a turn may take.
    private func coachRequests(forSession session: UUID) -> CoachChatModel.Requests {
        let source = APICoachSource(
            client: auth.sessionClient(forSession: session, timeout: APICoachSource.turnTimeout))
        return CoachChatModel.Requests(
            thread: { try await source.thread() },
            send: { text in try await source.send(text) },
            undo: { id in try await source.undo(id) },
            deleteHistory: { try await source.deleteHistory() }
        ).bound(to: session, isActive: { auth.isSessionActive($0) })
    }

    /// The plan calendar on the week of `day`, else on this week.
    private func planCalendar(day: String?) -> AnyView {
        let session = auth.sessionId
        return AnyView(
            PlanCalendarView(
                model: PlanCalendarModel(
                    today: PlanDays.localDay(.now, calendar: .current), day: day,
                    weekStart: profile?.preferences?.weekStart ?? 1,
                    requests: planRequests(forSession: session)),
                generation: {
                    PlanGenerationModel(
                        today: PlanDays.localDay(.now, calendar: .current),
                        requests: planGenerationRequests(forSession: session))
                },
                consents: consents
            ).id(session))
    }

    /// The training screens the coach's cards open.
    private var coachTraining: CoachTrainingLinks {
        CoachTrainingLinks(
            calendar: planCalendar,
            activity: { id in
                guard let item = healthSync.activities.first(where: { $0.id == id }) else { return nil }
                return AnyView(
                    ActivitySummaryView(
                        activity: item.payload, loadDetail: { try await loadDetail(id) },
                        save: { await healthSync.updateActivity(id: id, $0, auth: auth) },
                        delete: { await healthSync.deleteActivity(id: id, auth: auth) },
                        analysis: analysisRequests.model(id: id), consents: consents))
            },
            refresh: { await healthSync.syncActivities(auth: auth) })
    }

    private func planRequests(forSession session: UUID) -> PlanCalendarModel.Requests {
        let source = APIPlanSource(client: auth.sessionClient(forSession: session))
        return PlanCalendarModel.Requests(
            week: { from, to in try await source.week(from: from, to: to) },
            update: { id, change in try await planChanged(source.update(id: id, change)) }
        ).bound(to: session, isActive: { auth.isSessionActive($0) })
    }

    /// The VO2max trend from the server, read on the session current at the start; a stale result is dropped.
    private func loadVo2max() async throws -> [Vo2maxPoint] {
        let session = auth.sessionId
        let points = try await APIVo2maxSource(client: auth.sessionClient(forSession: session))
            .trend(today: .now, calendar: .current)
        guard auth.isSessionActive(session) else { throw CancellationError() }
        return points
    }

    /// The activity list's pull to refresh: a HealthKit catch-up when connected, then a sync with the server.
    private func refreshActivities() async {
        await consents.load()
        await healthSync.loadActivities(auth: auth, consents: consents)
    }

    /// Reads the profile again on the session current at the start; a stale or failed read keeps what is shown.
    private func reloadProfile() async {
        let session = auth.sessionId
        let loaded = await auth.loadProfile(forSession: session)
        guard auth.isSessionActive(session), case .loaded = loaded else { return }
        result = loaded
    }

    /// Loads the profile and consents bound to the session current at the start; a stale result is dropped.
    private func load() async {
        let session = auth.sessionId
        guard
            let loaded = await healthSync.loadAccount(
                auth: auth, consents: consents, loadProfile: { await auth.loadProfile(forSession: $0) },
                loadConsents: { await consents.load() }),
            auth.isSessionActive(session)
        else { return }
        result = loaded
        if healthSync.accountId != nil {
            await healthSync.loadActivities(auth: auth, consents: consents)
        }
    }
}

extension MainView {
    private func observeHealthPreferences() async {
        if #available(iOS 27, *) {
            for await _ in NotificationCenter.default.notifications(
                named: HKHealthStore.HKUserPreferencesDidChangeMessage.name)
            {
                guard scenePhase == .active else { continue }
                await healthSync.preferencesDidChange()
            }
        }
    }

    /// The Today tab (#674) on the current session: the training load, the plan week and today's nutrition, read like
    /// the other tabs; a stale result is dropped.
    fileprivate func homeTab(open: @escaping (Tab) -> Void) -> some View {
        let session = auth.sessionId
        let plan = APIPlanSource(client: auth.sessionClient(forSession: session))
        return HomeView(
            name: profile?.displayName, email: email, openProfile: { open(.profile) },
            sources: HomeView.Sources(
                trainingLoad: loadTrainingLoad,
                planWeek: { monday in
                    let week = try await plan.week(from: monday, to: PlanDays.add(6, to: monday))
                    guard auth.isSessionActive(session) else { throw CancellationError() }
                    return week
                },
                nutrition: { await healthSync.nutrition?.today() }),
            links: HomeView.Links(
                training: { open(.training) }, nutrition: { open(.nutrition) },
                planCalendar: { planCalendar(day: nil) }),
            consents: consents, activities: healthSync.activities, workouts: healthSync.strength?.history ?? [],
            lastSync: healthSync.lastCatchUpAt,
            nutritionReady: healthSync.nutrition != nil
        )
        .id(session)
    }

    /// The weekly summary screen on the current session.
    fileprivate func weeklySummaryScreen() -> AnyView {
        AnyView(WeeklySummaryView(fetch: loadWeeklySummary, consents: consents).id(auth.sessionId))
    }

    /// The weekly summary of `week` from the server, read on the session current at the start; a stale result is dropped.
    fileprivate func loadWeeklySummary(week: String?) async throws -> WeeklySummaryReport {
        let session = auth.sessionId
        let summary = try await APIWeeklySummarySource(client: auth.sessionClient(forSession: session))
            .summary(week: week)
        guard auth.isSessionActive(session) else { throw CancellationError() }
        return summary
    }

    /// AI plan generation, bound to `session` like the calendar. Its client waits as long as a generation may take. Only
    /// keeping a draft changes the active plans (#695), so only that sends the schedule to the Watch.
    fileprivate func planGenerationRequests(forSession session: UUID) -> PlanGenerationModel.Requests {
        let source = APIPlanGenerationSource(
            client: auth.sessionClient(forSession: session, timeout: APIPlanGenerationSource.timeout))
        return PlanGenerationModel.Requests(
            generate: { choices in try await source.generate(choices) },
            discard: { id in try await source.discard(id: id) },
            draft: { try await source.draft() },
            accept: { id in try await planChanged(source.accept(id: id)) }
        ).bound(to: session, isActive: { auth.isSessionActive($0) })
    }

    /// Passes `value` through and sends the changed plan to the Watch.
    fileprivate func planChanged<Value>(_ value: Value) -> Value {
        Task { await healthSync.syncWorkoutSchedule(auth: auth) }
        return value
    }

    // Device permissions remain local. The web profile shows only the latest report.
    private var settledHealthConsent: Bool? {
        if consents.allowsUse(.health_data) { return true }
        if consents.isWithdrawn(.health_data) { return false }
        return nil
    }

    private var deviceReport: String {
        "\(auth.sessionId)-\(healthSync.workoutSchedule.account == auth.accountId)-\(profile?.version ?? 0)-\(healthSync.authorizationState == .requested)-\(healthSync.workoutSchedule.isEnabled)-\(String(describing: settledHealthConsent))"
    }

    private func reportDevice() async {
        guard case .loaded(let profile, let tag) = result, profile.onboardingCompletedAt != nil,
            let account = auth.accountId, UUID(uuidString: profile.id) == account,
            healthSync.workoutSchedule.account == account, let granted = settledHealthConsent
        else { return }
        let session = auth.sessionId
        let requested = granted && healthSync.authorizationState == .requested
        let enabled = healthSync.workoutSchedule.isEnabled
        guard profile.appleStatus?.healthRequested != requested || profile.appleStatus?.workoutEnabled != enabled else {
            return
        }
        do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
        guard auth.isSessionActive(session), settledHealthConsent == granted else { return }
        let outcome = await auth.updateProfile(
            .init(appleStatus: .init(healthRequested: requested, workoutEnabled: enabled)), etag: tag)
        if auth.isSessionActive(session), outcome == .saved || outcome == .conflict { await reloadProfile() }
    }

}
