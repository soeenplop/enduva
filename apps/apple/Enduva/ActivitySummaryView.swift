import EnduvaKit
import SwiftUI

/// An activity's header, after the Stitch detail screen: title, start, RPE and the four key figures. The route map,
/// charts and splits follow in task 1.7b.
struct ActivitySummaryView: View {
    let activity: ActivityData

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
                    activity.sport == .ride ? "activity.stat.speed" : "activity.stat.pace",
                    ActivityFormat.pace(activity))
                stat("activity.stat.duration", ActivityFormat.clock(activity.durationS))
                stat("activity.stat.heartRate", activity.avgHeartRate.map(ActivityFormat.heartRate))
                stat(
                    "activity.stat.elevation",
                    activity.elevationGainM.map { ActivityFormat.elevation($0) })
                stat("activity.stat.source", nil, label: Text(activity.source.labelKey))
            }
        }
        .navigationBarTitleDisplayMode(.inline)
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
        NavigationStack { ActivitySummaryView(activity: ActivityFixtures.items[0].payload) }
    }
#endif
