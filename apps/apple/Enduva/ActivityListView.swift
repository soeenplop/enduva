import EnduvaKit
import SwiftUI

/// The Training tab, after the Stitch "iPhone Ausdauer & Health-Import" list: this week's distance, sport chips and
/// one card per activity, newest first. A card opens the activity; the Health button opens the Apple Health import.
/// The training-load card above the chips opens the load chart. Lives in a `NavigationStack`.
struct ActivityListView<HealthImport: View>: View {
    let activities: [SyncItem<ActivityData>]
    let refresh: () async -> Void
    /// The server detail (streams and training load) of the activity with this id.
    let loadDetail: (UUID) async throws -> ActivityServerDetail?
    /// Saves an edit of the activity with this id.
    let save: (UUID, ActivityEdit) async -> ActivityChange
    /// Deletes the activity with this id.
    let delete: (UUID) async -> ActivityChange
    /// The training-load series and methods on the current session.
    let loadTrainingLoad: TrainingLoadModel.Fetch
    /// Counts finished activity syncs; the training load reloads when it changes.
    var activitySyncs = 0
    /// The VO2max trend on the current session.
    var loadVo2max: Vo2maxCard.Fetch = { [] }
    /// The AI analysis requests for the detail; without them the detail has no analysis card.
    var analysis: ActivityAnalysisCard.Requests?
    /// The overall AI analysis screen; without it the list has no card for it.
    var overallAnalysis: (() -> AnyView)?
    /// The consent settings the health-data consent hints link to; without them the hints have no link.
    var consents: ConsentsModel?
    /// The plan calendar; without it the list has no card for it.
    var plan: (() -> AnyView)?
    /// The weekly summary; without it the list has no card for it.
    var weeklySummary: (() -> AnyView)?
    /// The strength screens; without them the header has no workout button.
    var strength: (() -> AnyView)?
    @ViewBuilder let healthImport: () -> HealthImport

    @State private var sport: ActivitySport?
    @State private var trainingLoad = TrainingLoadModel()

    var body: some View {
        let visible = ActivityListing.visible(activities, sport: sport)
        CardPage {
            header
            TrainingLoadCard(model: trainingLoad, fetch: loadTrainingLoad, consents: consents)
            Vo2maxCard(fetch: loadVo2max, activitySyncs: activitySyncs, consents: consents)
            if let plan { PlanLinkCard(destination: plan) }
            if let weeklySummary { WeeklySummaryLinkCard(destination: weeklySummary) }
            if let overallAnalysis { OverallAnalysisLinkCard(destination: overallAnalysis) }
            SportChips(selection: $sport)
            if visible.isEmpty {
                emptyCard
            }
            LazyVStack(spacing: 16) {
                ForEach(visible) { item in
                    NavigationLink(value: item.id) { ActivityCard(item: item) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("activity.row")
                }
            }
        }
        .refreshable {
            await refresh()
            await trainingLoad.load(loadTrainingLoad)
        }
        .refreshingTrainingLoad(trainingLoad, fetch: loadTrainingLoad)
        .toolbar(.hidden, for: .navigationBar)
        .navigationDestination(for: UUID.self) { id in
            if let item = activities.first(where: { $0.id == id }) {
                ActivitySummaryView(
                    activity: item.payload, loadDetail: { try await loadDetail(id) },
                    save: { await save(id, $0) }, delete: { await delete(id) },
                    analysis: analysis?.model(id: id), consents: consents ?? analysis?.consents)
            }
        }
    }

    private var header: some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 2) {
                let calendar = Calendar(identifier: .iso8601)
                let distance = ActivityListing.weekDistanceM(activities, containing: .now, calendar: calendar)
                Text("activities.weekLine \(HomeView.week(of: .now)) \(ActivityFormat.distance(distance, sport: .run))")
                    .font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
                PageTitle(text: "tab.training")
            }
            Spacer()
            if let strength {
                NavigationLink {
                    strength()
                } label: {
                    Label("activities.strength", systemImage: "dumbbell.fill").labelStyle(.iconOnly)
                        .font(.subheadline.weight(.semibold))
                        .frame(minWidth: 44, minHeight: 44)
                        .background(Palette.surface, in: .rect(cornerRadius: 8))
                        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.border))
                }
                .foregroundStyle(Palette.primary)
                .accessibilityIdentifier("activities.strength")
            }
            NavigationLink {
                healthImport()
            } label: {
                Label("activities.health", systemImage: "heart.fill")
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 12).frame(minHeight: 44)
                    .background(Palette.surface, in: .rect(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.border))
            }
            .foregroundStyle(Palette.primary)
            .accessibilityIdentifier("activities.health")
        }
    }

    private var emptyCard: some View {
        FjordCard(spacing: 8) {
            HStack(alignment: .top, spacing: 16) {
                IconTile(systemName: "figure.run")
                VStack(alignment: .leading, spacing: 4) {
                    CardTitle(text: activities.isEmpty ? "activities.empty.title" : "activities.empty.filtered")
                    if activities.isEmpty {
                        Text("activities.empty.text").font(.subheadline).foregroundStyle(Palette.muted)
                    }
                }
            }
        }
    }
}

/// The sport filter: "All" and one chip per sport, scrolling sideways.
private struct SportChips: View {
    @Binding var selection: ActivitySport?

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                chip(nil) { Text("activities.sport.all") }
                ForEach(ActivitySport.allCases, id: \.self) { sport in chip(sport) { sport.label } }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("activities.sport.label"))
    }

    private func chip(_ sport: ActivitySport?, @ViewBuilder label: () -> Text) -> some View {
        let selected = selection == sport
        return Button {
            selection = sport
        } label: {
            label().font(.caption.weight(.semibold))
                .padding(.horizontal, 16).frame(minHeight: 44)
                .foregroundStyle(selected ? Palette.onPrimary : Palette.muted)
                .background(selected ? Palette.primary : Palette.surfaceMuted, in: .rect(cornerRadius: 8))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("activities.sport.\(sport?.rawValue ?? "all")")
    }
}

/// One activity: sport and start, the effort or source, the title, then distance · pace and time · heart rate.
private struct ActivityCard: View {
    let item: SyncItem<ActivityData>

    var body: some View {
        let activity = item.payload
        FjordCard(spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                HStack(spacing: 4) {
                    activity.typeLabel
                    Text(
                        verbatim: "· \(activity.startedAt.formatted(.dateTime.weekday().day().month().hour().minute()))"
                    )
                }
                .font(.caption.weight(.semibold)).foregroundStyle(Palette.primary)
                Spacer()
                if item.pending {
                    Image(systemName: "arrow.triangle.2.circlepath").font(.caption).foregroundStyle(Palette.muted)
                        .accessibilityLabel(Text("activities.pending"))
                }
                badge(activity)
            }
            HStack(spacing: 12) {
                RouteThumbnail(item: item)
                VStack(alignment: .leading, spacing: 4) {
                    activity.displayTitle.font(.manrope(18, relativeTo: .headline)).foregroundStyle(Palette.text)
                    metricLine(
                        activity.distanceM.map { ActivityFormat.distance($0, sport: activity.sport) },
                        ActivityFormat.pace(activity))
                    metricLine(
                        ActivityFormat.clock(activity.durationS), activity.avgHeartRate.map(ActivityFormat.heartRate))
                }
            }
        }
        .contentShape(.rect)
    }

    private func badge(_ activity: ActivityData) -> StatusBadge {
        if let rpe = activity.rpe { return StatusBadge(text: "activities.rpe \(rpe)") }
        return StatusBadge(text: activity.source.labelKey, color: Palette.muted)
    }

    @ViewBuilder
    private func metricLine(_ first: String?, _ second: String?) -> some View {
        let parts = [first, second].compactMap(\.self)
        if !parts.isEmpty {
            Text(verbatim: parts.joined(separator: " · ")).font(.subheadline).monospacedDigit()
                .foregroundStyle(Palette.muted)
        }
    }
}

extension ActivityData {
    /// The user's title, else the activity's type name.
    var displayTitle: Text { title.map { Text(verbatim: $0) } ?? typeLabel }

    /// The subtype's name for another sport (Padel, HIIT …), otherwise the sport's name.
    var typeLabel: Text {
        guard sport == .other, let name = subType.flatMap({ OtherSportNames.names[$0] }) else { return sport.label }
        return Text(name)
    }
}

extension ActivitySource {
    var labelKey: LocalizedStringKey {
        switch self {
        case .healthkit: "source.healthkit"
        case .fit: "source.fit"
        case .gpx: "source.gpx"
        case .tcx: "source.tcx"
        case .manual: "source.manual"
        }
    }
}

#if DEBUG
    #Preview {
        NavigationStack {
            ActivityListView(
                activities: ActivityFixtures.items, refresh: {}, loadDetail: ActivityFixtures.detail(for:),
                save: { _, _ in .synced }, delete: { _ in .synced },
                loadTrainingLoad: { TrainingLoadFixtures.snapshot }, healthImport: { Text(verbatim: "Health") })
        }
    }
#endif
