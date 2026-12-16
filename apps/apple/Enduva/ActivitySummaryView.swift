import EnduvaKit
import SwiftUI

/// An activity's detail, after the Stitch detail screen: title, start, RPE and the key figures, then the route map, the
/// stream charts and the 1 km splits from the server's stream preview. Without GPS there is no map, an empty series has
/// no chart, and an activity without a stream (or not yet on the server) shows just its figures. The toolbar edits
/// the activity's metadata; the last card deletes it after a confirmation, and the detail closes.
struct ActivitySummaryView: View {
    enum RemoteDetail: Equatable {
        case loading
        case loaded(ActivityServerDetail?)
        case failed
        /// No active `health_data` consent: the server hides the activity's streams and load.
        case consentRequired
    }

    let activity: ActivityData
    let loadDetail: () async throws -> ActivityServerDetail?
    let save: (ActivityEdit) async -> ActivityChange
    let delete: () async -> ActivityChange
    /// The AI analysis card's model, when the detail shows one.
    @State private var analysis: ActivityAnalysisModel?
    let consents: ConsentsModel?

    @State private var remote = RemoteDetail.loading
    @State private var editing = false
    @State private var confirmingDelete = false
    @State private var deleting = false
    @State private var deleteFailed = false
    @Environment(\.dismiss) private var dismiss

    init(
        activity: ActivityData, loadDetail: @escaping () async throws -> ActivityServerDetail?,
        save: @escaping (ActivityEdit) async -> ActivityChange, delete: @escaping () async -> ActivityChange,
        analysis: ActivityAnalysisModel? = nil, consents: ConsentsModel? = nil
    ) {
        self.activity = activity
        self.loadDetail = loadDetail
        self.save = save
        self.delete = delete
        _analysis = State(initialValue: analysis)
        self.consents = consents
    }

    var body: some View {
        CardPage {
            VStack(alignment: .leading, spacing: 4) {
                activity.displayTitle.font(.manrope(24, relativeTo: .title)).foregroundStyle(Palette.text)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("activity.title")
                HStack {
                    Text(verbatim: activity.startedAt.formatted(date: .complete, time: .shortened))
                        .font(.subheadline).foregroundStyle(Palette.muted)
                    Spacer()
                    if let rpe = activity.rpe { StatusBadge(text: "activities.rpe \(rpe)") }
                }
            }
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible())], spacing: 12) {
                stat(
                    "activity.stat.distance",
                    activity.distanceM.map { ActivityFormat.distance($0, sport: activity.sport) })
                stat(
                    ActivityFormat.showsSpeed(activity.sport) ? "activity.stat.speed" : "activity.stat.pace",
                    ActivityFormat.pace(activity))
                stat("activity.stat.duration", ActivityFormat.clock(activity.durationS))
                stat("activity.stat.heartRate", activity.avgHeartRate.map(ActivityFormat.heartRate))
                stat(
                    "activity.stat.elevation",
                    activity.elevationGainM.map { ActivityFormat.elevation($0) })
                stat("activity.stat.source", nil, label: Text(activity.source.labelKey))
            }
            if case .loaded(let detail) = remote, let load = detail?.trainingLoad {
                ActivityLoadCard(load: load)
            }
            if let analysis { ActivityAnalysisCard(model: analysis, consents: consents) }
            streamSections
            deleteCard
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("activity.edit") { editing = true }.accessibilityIdentifier("activity.edit")
            }
        }
        .sheet(isPresented: $editing) { ActivityEditView(activity: activity, save: saveEdit) }
        .confirmationDialog("activity.delete.confirm.text", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("activity.delete.confirm", role: .destructive) { Task { await performDelete() } }
                .accessibilityIdentifier("activity.delete.confirm")
        }
        .alert("activity.delete.failed", isPresented: $deleteFailed) {}
        .task { await load() }
    }

    private var deleteCard: some View {
        FjordCard(spacing: 8) {
            Text("activity.delete.text").font(.subheadline).foregroundStyle(Palette.muted)
            Button(role: .destructive) {
                confirmingDelete = true
            } label: {
                Text("activity.delete").font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 44)
            }
            .foregroundStyle(Palette.danger)
            .disabled(deleting)
            .accessibilityIdentifier("activity.delete")
        }
    }

    /// A delete that waits to be sent is already gone here, so the detail closes unless the store refused it.
    private func performDelete() async {
        deleting = true
        let result = await delete()
        deleting = false
        if result == .failed { deleteFailed = true } else { dismiss() }
    }

    @ViewBuilder private var streamSections: some View {
        switch remote {
        case .loading:
            ProgressView().frame(maxWidth: .infinity)
        case .failed:
            Text("activity.preview.failed").font(.subheadline).foregroundStyle(Palette.muted)
        case .consentRequired:
            HealthDataConsentHint(text: "activity.preview.consentRequired", consents: consents)
        case .loaded(let detail):
            if let streams = detail?.streams {
                if streams.route.count >= 2 { RouteMapCard(route: streams.route) }
                ForEach(ActivityChartSeries.series(streams, sport: activity.sport)) {
                    StreamChartCard(series: $0, sport: activity.sport)
                }
                let rows = ActivitySplitRow.rows(streams.splits)
                if !rows.isEmpty { SplitsCard(rows: rows, sport: activity.sport) }
            }
        }
    }

    private func saveEdit(_ edit: ActivityEdit) async -> ActivityChange {
        let result = await save(edit)
        if result == .synced { await reload() }
        return result
    }

    private func load() async {
        guard remote == .loading else { return }
        await reload()
    }

    private func reload() async {
        do {
            remote = .loaded(try await loadDetail())
        } catch let error as ActivityDetailUnavailable where error.consentRequired {
            remote = .consentRequired
        } catch {
            remote = .failed
        }
    }

    /// One figure on a card; a dash, read as "no data", when the activity doesn't have it.
    private func stat(_ title: LocalizedStringKey, _ value: String?, label: Text? = nil) -> some View {
        FjordCard(spacing: 4) {
            Eyebrow(text: title)
            Group {
                if let label {
                    label
                } else if let value {
                    Text(verbatim: value)
                } else {
                    Text(verbatim: "—").accessibilityLabel(Text("activity.noData"))
                }
            }
            .font(.manrope(18, relativeTo: .headline)).monospacedDigit().foregroundStyle(Palette.text)
        }
        .accessibilityElement(children: .combine)
    }
}

#if DEBUG
    #Preview {
        NavigationStack {
            ActivitySummaryView(
                activity: ActivityFixtures.items[0].payload,
                loadDetail: {
                    ActivityServerDetail(streams: ActivityFixtures.preview, trainingLoad: ActivityFixtures.sampleLoad)
                },
                save: { _ in .synced }, delete: { .synced })
        }
    }
#endif
