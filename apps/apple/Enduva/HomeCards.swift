import EnduvaKit
import SwiftUI

// The Today tab's cards (#674). Each opens its screen and keeps an empty state with a next step where the user has no
// data yet.

/// Today's diary day and targets, whichever day the diary shows.
struct HomeNutrition {
    var day: DiaryDay
    /// Nil while the targets are unknown (offline, or a profile value missing).
    var target: DailyNutritionTarget?
}

/// A card that opens a screen: the whole card is the button.
private struct HomeCardButton<Content: View>: View {
    let action: (() -> Void)?
    @ViewBuilder let content: Content

    var body: some View {
        if let action {
            Button(action: action) { FjordCard { content }.contentShape(.rect) }.buttonStyle(.plain)
        } else {
            FjordCard { content }
        }
    }
}

/// What a card shows while its data isn't there.
private struct HomeLoadState<Value>: View {
    let load: HomeLoad<Value>
    let consents: ConsentsModel?

    var body: some View {
        switch load {
        case .loading: ProgressView().frame(maxWidth: .infinity)
        case .failed: Text("home.failed").font(.subheadline).foregroundStyle(Palette.muted)
        case .consentRequired: HealthDataConsentHint(text: "home.consentRequired", consents: consents)
        case .loaded: EmptyView()
        }
    }
}

private func number(_ value: Double) -> String { value.formatted(.number.precision(.fractionLength(0))) }
private func signed(_ value: Double) -> String {
    value.formatted(.number.precision(.fractionLength(0)).sign(strategy: .always(includingZero: false)))
}

/// Form (TSB), fitness (CTL), the planned sessions done this week and the week's training days.
struct HomeFormCard: View {
    let training: HomeLoad<TrainingLoadSnapshot>
    let plan: PlanWeek?
    let monday: String
    let today: String
    let calendar: Calendar
    let consents: ConsentsModel?
    let open: (() -> Void)?

    var body: some View {
        HomeCardButton(action: training.value == nil ? nil : open) {
            HStack(alignment: .firstTextBaseline) {
                Eyebrow(text: "home.form.title")
                Spacer()
                Image(systemName: "waveform.path.ecg").foregroundStyle(Palette.primary).accessibilityHidden(true)
            }
            if let snapshot = training.value {
                if snapshot.pending { StatusBadge(text: "trainingLoad.pending", color: Palette.muted) }
                content(snapshot)
            } else {
                HomeLoadState(load: training, consents: consents)
            }
        }
        .accessibilityIdentifier("home.form")
    }

    @ViewBuilder private func content(_ snapshot: TrainingLoadSnapshot) -> some View {
        if let form = TodayOverview.form(snapshot, monday: monday, today: today, calendar: calendar) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(verbatim: signed(form.tsb)).font(.manrope(32, relativeTo: .largeTitle)).monospacedDigit()
                    .foregroundStyle(Palette.primary)
                    .accessibilityLabel(Text("home.form.tsb \(signed(form.tsb))"))
                StatusBadge(text: Self.stateText(form.state))
            }
            Group {
                if let change = form.ctlChange {
                    Text("home.form.fitnessChange \(number(form.ctl)) \(signed(change))")
                } else {
                    Text("home.form.fitness \(number(form.ctl))")
                }
            }
            .font(.subheadline).foregroundStyle(Palette.muted)
        } else {
            Text("home.form.empty").font(.subheadline).foregroundStyle(Palette.muted)
        }
        Divider().overlay(Palette.border)
        let days = TodayOverview.momentum(snapshot, monday: monday, today: today, calendar: calendar)
        HStack {
            Text("home.momentum").font(.footnote.weight(.semibold))
            Spacer()
            Group {
                if let goal = plan.flatMap(TodayOverview.goal) {
                    Text("home.goal.plan \(goal.done) \(goal.planned)")
                } else {
                    Text("home.momentum.days \(days.count(where: \.trained))")
                }
            }
            .font(.footnote.weight(.semibold)).foregroundStyle(Palette.primary)
        }
        HStack(spacing: 4) {
            ForEach(days) { day in
                RoundedRectangle(cornerRadius: 2)
                    .fill(day.trained ? Palette.primary : Palette.surfaceMuted)
                    .opacity(day.isFuture ? 0.5 : 1)
                    .overlay(RoundedRectangle(cornerRadius: 2).strokeBorder(day.isToday ? Palette.primary : .clear))
                    .frame(height: 8)
            }
        }
        .accessibilityElement()
        .accessibilityLabel(Text("home.momentum.days \(days.count(where: \.trained))"))
    }

    private static func stateText(_ state: TodayOverview.FormState) -> LocalizedStringKey {
        switch state {
        case .fresh: "home.form.fresh"
        case .balanced: "home.form.balanced"
        case .fatigued: "home.form.fatigued"
        }
    }
}

/// Today's endurance or strength sessions of the plan.
struct HomeSessionCard: View {
    enum Kind { case endurance, strength }

    let kind: Kind
    let plan: HomeLoad<PlanWeek>
    let today: String
    let planCalendar: (() -> AnyView)?

    var body: some View {
        if let planCalendar {
            NavigationLink {
                planCalendar()
            } label: {
                card.contentShape(.rect)
            }.buttonStyle(.plain)
        } else {
            card
        }
    }

    private var card: some View {
        FjordCard {
            if let week = plan.value {
                let sessions = TodayOverview.sessions(week, today: today)
                let items = kind == .endurance ? sessions.endurance : sessions.strength
                if kind == .endurance || !items.isEmpty {
                    let featured = items.first(where: { $0.isOpen })
                    let photo =
                        kind == .strength
                        ? "pillar-strength"
                        : featured?.kind == .endurance(.ride) ? "pillar-endurance" : "hero-trail-run"
                    VStack(alignment: .leading, spacing: 6) {
                        Spacer(minLength: 48)
                        if let featured {
                            PlanFormat.name(featured).font(.manrope(28, relativeTo: .title))
                            if let targets = PlanFormat.targets(featured) {
                                Text(verbatim: targets).font(.subheadline.weight(.semibold))
                            }
                        }
                    }
                    .foregroundStyle(.white)
                    .padding(16)
                    .frame(maxWidth: .infinity, minHeight: featured == nil ? 112 : 180, alignment: .bottomLeading)
                    .background {
                        FjordPhoto(name: photo)
                            .overlay(
                                LinearGradient(
                                    colors: [.clear, .black.opacity(0.82)], startPoint: .top, endPoint: .bottom))
                    }
                    .clipShape(.rect(cornerRadius: 16))
                }
            }
            HStack(alignment: .top) {
                Eyebrow(text: kind == .endurance ? "home.endurance.eyebrow" : "home.strength.eyebrow", color: tint)
                Spacer()
                if let week = plan.value, !week.adaptations.isEmpty { StatusBadge(text: "home.week.adapted") }
                Image(systemName: kind == .endurance ? "figure.run" : "dumbbell").foregroundStyle(tint)
                    .accessibilityHidden(true)
            }
            if let week = plan.value {
                let today = TodayOverview.sessions(week, today: today)
                let sessions = kind == .endurance ? today.endurance : today.strength
                if sessions.isEmpty {
                    Text(week.hasPlan ? "home.session.none" : "home.session.noPlan")
                        .font(.subheadline).foregroundStyle(Palette.muted)
                }
                let featuredID = sessions.first(where: { $0.isOpen })?.id
                ForEach(sessions.filter { $0.id != featuredID }) { session in
                    row(session)
                }
                Text(week.hasPlan ? "home.plan.open" : "home.plan.create")
                    .font(.subheadline.weight(.semibold)).foregroundStyle(Palette.primary)
            } else {
                HomeLoadState(load: plan, consents: nil)
            }
        }
        .accessibilityIdentifier(kind == .endurance ? "home.endurance" : "home.strength")
    }

    private var tint: Color { kind == .endurance ? Palette.primary : Palette.secondary }

    private func row(_ session: PlannedSessionItem) -> some View {
        HStack(spacing: 12) {
            IconTile(systemName: PlanFormat.icon(session.kind), tint: tint)
            VStack(alignment: .leading, spacing: 2) {
                PlanFormat.name(session).font(.body.weight(.semibold)).foregroundStyle(Palette.text)
                if let targets = PlanFormat.targets(session) {
                    Text(verbatim: targets).font(.footnote).foregroundStyle(Palette.muted)
                }
            }
            Spacer()
            switch session.status {
            case .done: StatusBadge(text: "plan.status.done")
            case .skipped: StatusBadge(text: "plan.status.skipped", color: Palette.muted)
            case .planned, .moved, .other: EmptyView()
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Today's intake against the day's targets, with the macros.
struct HomeNutritionCard: View {
    let nutrition: HomeLoad<HomeNutrition>
    let consents: ConsentsModel?
    let open: (() -> Void)?

    var body: some View {
        HomeCardButton(action: nutrition.value == nil ? nil : open) {
            HStack {
                Image(systemName: "fork.knife").accessibilityHidden(true)
                CardTitle(text: "tab.nutrition")
                Spacer()
                if let today = nutrition.value {
                    if let target = today.target, target.totalKcal > 0 {
                        EnergyRing(fraction: (today.day.totals.energyKcal ?? 0) / Double(target.totalKcal))
                    }
                    kcal(today)
                }
            }
            if let today = nutrition.value {
                content(today)
            } else {
                HomeLoadState(load: nutrition, consents: consents)
            }
        }
        .accessibilityIdentifier("home.nutrition")
    }

    private func kcal(_ today: HomeNutrition) -> some View {
        let eaten = number(today.day.totals.energyKcal ?? 0)
        return Group {
            if let target = today.target {
                Text("home.nutrition.kcal \(eaten) \(number(Double(target.totalKcal)))")
            } else {
                Text("home.nutrition.kcalOnly \(eaten)")
            }
        }
        .font(.subheadline.weight(.semibold)).monospacedDigit().foregroundStyle(Palette.primary)
    }

    @ViewBuilder private func content(_ today: HomeNutrition) -> some View {
        if let target = today.target {
            let totals = today.day.totals
            HStack(spacing: 12) {
                macro("nutrition.carbs", value: totals.carbohydrate, target: target.carbsG)
                macro("nutrition.protein", value: totals.protein, target: target.proteinG)
                macro("nutrition.fat", value: totals.fat, target: target.fatG)
            }
        } else {
            Text("home.nutrition.noTarget").font(.footnote).foregroundStyle(Palette.muted)
        }
        if today.day.entries.isEmpty {
            Text("home.nutrition.empty").font(.footnote).foregroundStyle(Palette.muted)
        }
    }

    private func macro(_ label: LocalizedStringKey, value: Double?, target: Int) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.caption.weight(.semibold)).foregroundStyle(Palette.muted).lineLimit(1)
            Text("home.nutrition.macro \(number(value ?? 0)) \(target)").font(.caption).monospacedDigit()
            ProgressView(value: min(value ?? 0, Double(target)), total: Double(max(target, 1)))
                .tint(Palette.primary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// A recent activity or strength workout.
enum HomeRecent: Identifiable {
    case activity(SyncItem<ActivityData>)
    case workout(LoggedWorkout)

    var id: UUID {
        switch self {
        case .activity(let item): item.id
        case .workout(let workout): workout.id
        }
    }

    var startedAt: Date {
        switch self {
        case .activity(let item): item.payload.startedAt
        case .workout(let workout): workout.workout.startedAt
        }
    }

    /// Activities and finished workouts, newest first, at most `limit`.
    static func merge(_ activities: [SyncItem<ActivityData>], _ workouts: [LoggedWorkout], limit: Int = 5)
        -> [HomeRecent]
    {
        let all = activities.map(HomeRecent.activity) + workouts.filter(\.isFinished).map(HomeRecent.workout)
        return Array(all.sorted { $0.startedAt > $1.startedAt }.prefix(limit))
    }
}

/// The newest sessions; nil `sessions` for want of the health-data consent.
struct HomeRecentCard: View {
    let sessions: [HomeRecent]?
    let consents: ConsentsModel?
    let open: (() -> Void)?

    var body: some View {
        HomeCardButton(action: sessions?.isEmpty == false ? open : nil) {
            CardTitle(text: "home.recent.title")
            if let sessions {
                if sessions.isEmpty {
                    Text("home.recent.empty").font(.subheadline).foregroundStyle(Palette.muted)
                }
                ForEach(sessions) { session in row(session) }
            } else {
                HomeLoadState<Void>(load: .consentRequired, consents: consents)
            }
        }
        .accessibilityIdentifier("home.recent")
    }

    private func row(_ session: HomeRecent) -> some View {
        HStack(spacing: 12) {
            switch session {
            case .activity(let item):
                RouteThumbnail(item: item)
                VStack(alignment: .leading, spacing: 2) {
                    item.payload.displayTitle.font(.body.weight(.semibold)).foregroundStyle(Palette.text)
                    detail(
                        item.payload.startedAt,
                        item.payload.distanceM.map { ActivityFormat.distance($0, sport: item.payload.sport) })
                }
            case .workout(let workout):
                FjordPhoto(name: "pillar-strength").frame(width: 104, height: 74)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: workout.workout.title).font(.body.weight(.semibold)).foregroundStyle(Palette.text)
                    detail(workout.workout.startedAt, nil)
                }
            }
            Spacer()
        }
        .accessibilityElement(children: .combine)
    }

    private func detail(_ start: Date, _ extra: String?) -> some View {
        let parts = [start.formatted(.dateTime.weekday().day().month().hour().minute())] + [extra].compactMap(\.self)
        return Text(verbatim: parts.joined(separator: " · ")).font(.footnote).foregroundStyle(Palette.muted)
    }
}
