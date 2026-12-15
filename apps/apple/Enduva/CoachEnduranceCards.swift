import EnduvaKit
import SwiftUI

// The overviews of the coach's plan and activity cards (#86 phase 3) and the screens they open.

/// A plan: its dates and size, and its sessions by day or, for a longer one, its weeks.
struct CoachPlanOverview: View {
    let plan: CoachPlanCard

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: facts).font(.subheadline).foregroundStyle(Palette.muted)
            if plan.sessions.isEmpty {
                ForEach(Array(plan.weeks.prefix(CoachPlanFormat.maxRows).enumerated()), id: \.offset) { _, week in
                    HStack(alignment: .firstTextBaseline) {
                        Text("coach.card.plan.week \(PlanFormat.shortDay(week.startDate))")
                        Spacer()
                        Text(verbatim: CoachPlanFormat.week(week)).foregroundStyle(Palette.muted).monospacedDigit()
                    }
                    .font(.subheadline)
                    .accessibilityElement(children: .combine)
                }
                CoachMoreRows(hidden: plan.weeks.count - CoachPlanFormat.maxRows)
            } else {
                CoachSessionRows(sessions: plan.sessions)
            }
        }
    }

    private var facts: String {
        var parts = [
            PlanFormat.range(from: plan.startDate, to: plan.endDate),
            String(localized: "coach.card.plan.sessions \(plan.sessionCount)"),
        ]
        switch plan.status {
        case "archived": parts.append(String(localized: "coach.card.plan.archived"))
        case "completed": parts.append(String(localized: "coach.card.plan.completed"))
        default: break
        }
        return parts.joined(separator: " · ")
    }
}

/// Sessions by day: the weekday, what is planned with its main target, and what became of it.
struct CoachSessionRows: View {
    let sessions: [CoachPlanSession]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(sessions.prefix(CoachPlanFormat.maxRows)) { CoachSessionRow(planned: $0) }
            CoachMoreRows(hidden: sessions.count - CoachPlanFormat.maxRows)
        }
    }
}

private struct CoachSessionRow: View {
    let planned: CoachPlanSession

    var body: some View {
        let session = planned.session
        let gone = planned.change == .removed || session.status == .skipped
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: PlanFormat.weekday(session.day)).fontWeight(.semibold)
                Text(verbatim: PlanFormat.shortDay(session.day)).foregroundStyle(Palette.muted)
            }
            .font(.caption)
            .frame(minWidth: 48, alignment: .leading)
            Image(systemName: PlanFormat.icon(session.kind)).foregroundStyle(Palette.primary)
                .frame(width: 24).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                PlanFormat.name(session).font(.subheadline.weight(.semibold))
                    .foregroundStyle(gone ? Palette.muted : Palette.text)
                    .strikethrough(gone)
                if let targets = CoachPlanFormat.targets(planned) {
                    Text(verbatim: targets).font(.footnote).foregroundStyle(Palette.muted)
                }
            }
            Spacer(minLength: 0)
            state
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var state: some View {
        if planned.change == .removed {
            StatusBadge(text: "coach.card.deleted", color: Palette.muted)
        } else if planned.session.status == .skipped {
            StatusBadge(text: "plan.status.skipped", color: Palette.muted)
        } else if planned.session.status == .done {
            StatusBadge(text: "plan.status.done")
        } else if let from = planned.session.originalDay {
            StatusBadge(text: "plan.status.moved \(PlanFormat.shortDay(from))", color: Palette.muted)
        }
    }
}

/// How many more rows there are, if any.
private struct CoachMoreRows: View {
    let hidden: Int

    var body: some View {
        if hidden > 0 {
            Text("coach.card.moreIngredients \(hidden)").font(.footnote).foregroundStyle(Palette.muted)
        }
    }
}

/// An activity's distance, time, pace (a ride: speed) and RPE in a line.
struct CoachActivityOverview: View {
    let activity: CoachActivityCard

    var body: some View {
        Text(verbatim: CoachPlanFormat.facts(activity)).font(.subheadline).monospacedDigit()
    }
}

enum CoachPlanFormat {
    /// Rows a card shows; the rest is a count.
    static let maxRows = 16

    /// "45 min · 10 km · Z2"; nil without targets.
    static func targets(_ planned: CoachPlanSession) -> String? {
        let parts = [PlanFormat.targets(planned.session), planned.zone.map { "Z\($0)" }].compactMap(\.self)
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// "4 sessions · 3.5 hr".
    static func week(_ week: CoachPlanCard.Week) -> String {
        var parts = [String(localized: "coach.card.plan.sessions \(week.sessions)")]
        if week.durationS > 0 {
            parts.append(
                Measurement(value: week.durationS / 3600, unit: UnitDuration.hours)
                    .formatted(
                        .measurement(
                            width: .abbreviated, usage: .asProvided,
                            numberFormatStyle: .number.precision(.fractionLength(0...1)))))
        }
        return parts.joined(separator: " · ")
    }

    /// "10.0 km · 48:20 · 4:50 min/km · RPE 6".
    static func facts(_ activity: CoachActivityCard, locale: Locale = .current) -> String {
        let sport = activity.sport ?? .run
        var parts: [String] = []
        if let distance = activity.distanceM {
            parts.append(ActivityFormat.distance(distance, sport: sport, locale: locale))
        }
        parts.append(ActivityFormat.clock(activity.durationS))
        if let speed = activity.speedMps, speed > 0 {
            parts.append(ActivityFormat.pace(speedMps: speed, sport: sport, locale: locale))
        }
        if let rpe = activity.rpe { parts.append("RPE \(rpe.formatted(.number.locale(locale)))") }
        return parts.joined(separator: " · ")
    }
}

/// What the chat needs to open the calendar and an activity; built on the signed-in session.
struct CoachTrainingLinks {
    /// The plan calendar on the week of a day; nil: this week.
    let calendar: (_ day: String?) -> AnyView
    /// The activity's detail; nil if this device doesn't have it.
    let activity: (UUID) -> AnyView?
    /// Pulls the activities from the server.
    let refresh: () async -> Void
}

/// The activity a card links to, once this device has it: the coach wrote it on the server, so it may need a sync.
struct CoachActivityLink: View {
    let links: CoachTrainingLinks
    let activityId: UUID
    @State private var synced = false

    var body: some View {
        if let detail = links.activity(activityId) {
            detail
        } else {
            CardPage {
                if synced {
                    AnalysisHint(text: "coach.card.activity.missing")
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            .task {
                await links.refresh()
                synced = true
            }
        }
    }
}
