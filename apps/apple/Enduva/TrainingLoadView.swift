import Charts
import EnduvaKit
import SwiftUI

/// The Training tab's training-load card: today's fitness, fatigue and form; opens the chart. While loading, empty or
/// failed it says so (with a retry) instead.
struct TrainingLoadCard: View {
    let model: TrainingLoadModel
    let fetch: TrainingLoadModel.Fetch
    /// For the consent hint's link to the consent settings.
    var consents: ConsentsModel?

    var body: some View {
        if case .loaded(let snapshot) = model.state, let today = snapshot.days.last, !snapshot.isEmpty {
            NavigationLink {
                TrainingLoadView(model: model, fetch: fetch, consents: consents)
            } label: {
                FjordCard(spacing: 8) {
                    HStack {
                        Eyebrow(text: "trainingLoad.title")
                        Text(verbatim: snapshot.scale.unitName)
                            .font(.caption2.weight(.semibold)).foregroundStyle(Palette.primary)
                        Spacer()
                        if snapshot.pending { StatusBadge(text: "trainingLoad.pending", color: Palette.muted) }
                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(Palette.muted)
                    }
                    TrainingLoadFigures(day: today)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("trainingLoad.card")
        } else {
            FjordCard(spacing: 8) {
                Eyebrow(text: "trainingLoad.title")
                TrainingLoadStatus(state: model.state, consents: consents) { await model.load(fetch) }
            }
            .accessibilityIdentifier("trainingLoad.card")
        }
    }
}

/// The training-load detail: fitness, fatigue and form over the chosen range, the weekly load and the load methods.
struct TrainingLoadView: View {
    let model: TrainingLoadModel
    let fetch: TrainingLoadModel.Fetch
    var consents: ConsentsModel?

    @Environment(\.calendar) private var calendar
    @State private var range = TrainingLoadRange.sixWeeks

    var body: some View {
        CardPage {
            PageTitle(text: "trainingLoad.title")
            ChartPeriodPicker(period: $range)
                .accessibilityIdentifier("trainingLoad.range")
            if case .loaded(let snapshot) = model.state, !snapshot.isEmpty {
                if snapshot.pending { StatusBadge(text: "trainingLoad.pending", color: Palette.muted) }
                let days = range.filter(snapshot.days, endingOn: .now, calendar: calendar)
                LoadChartCard(days: days, scale: snapshot.scale)
                WeeklyLoadCard(weeks: TrainingLoadShaping.weekly(days, calendar: calendar), scale: snapshot.scale)
                MethodsCard(methods: snapshot.methods, scale: snapshot.scale)
            } else {
                FjordCard { TrainingLoadStatus(state: model.state, consents: consents) { await model.load(fetch) } }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.load(fetch) }
        .task { await model.pollWhilePending(fetch) }
    }
}

/// Loading, failed with a retry, or loaded without any load yet.
private struct TrainingLoadStatus: View {
    let state: TrainingLoadModel.State
    let consents: ConsentsModel?
    let reload: () async -> Void

    var body: some View {
        switch state {
        case .loading:
            ProgressView().frame(maxWidth: .infinity)
        case .failed:
            Text("trainingLoad.failed").font(.subheadline).foregroundStyle(Palette.muted)
            Button("trainingLoad.retry") { Task { await reload() } }
                .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
                .accessibilityIdentifier("trainingLoad.retry")
        case .consentRequired:
            HealthDataConsentHint(text: "trainingLoad.consentRequired", consents: consents)
        case .loaded(let snapshot):
            Text(snapshot.pending ? "trainingLoad.pending" : "trainingLoad.empty")
                .font(.subheadline).foregroundStyle(Palette.muted)
        }
    }
}

/// Fitness, fatigue and form of one day, side by side.
private struct TrainingLoadFigures: View {
    let day: TrainingLoadDay

    var body: some View {
        HStack(alignment: .top) {
            figure("trainingLoad.ctl", day.ctl)
            figure("trainingLoad.atl", day.atl)
            figure("trainingLoad.tsb", day.tsb)
        }
    }

    private func figure(_ title: LocalizedStringKey, _ value: Double) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.caption).foregroundStyle(Palette.muted)
            Text(verbatim: "\(Int(value.rounded()))").font(.manrope(24, relativeTo: .title)).monospacedDigit()
                .foregroundStyle(Palette.text)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// CTL, ATL and TSB as lines over the range, with a VoiceOver summary of the last day.
private struct LoadChartCard: View {
    @Environment(\.calendar) private var calendar
    @State private var cursor: Date?
    let days: [TrainingLoadDay]
    let scale: TrainingLoadScale

    var body: some View {
        let names = (
            ctl: String(localized: "trainingLoad.ctl"), atl: String(localized: "trainingLoad.atl"),
            tsb: String(localized: "trainingLoad.tsb")
        )
        FjordCard(spacing: 8) {
            Eyebrow(text: "trainingLoad.chart")
            Chart(days, id: \.date) { day in
                line(day, names.ctl, day.ctl)
                line(day, names.atl, day.atl, dash: [6, 3])
                line(day, names.tsb, day.tsb, dash: [2, 3])
            }
            .chartForegroundStyleScale([
                names.ctl: Palette.primary, names.atl: Palette.accent, names.tsb: Palette.secondary,
            ])
            .inspectChart(selection: $cursor, label: cursor == nil ? nil : summary)
            .frame(height: 200)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("trainingLoad.chart"))
        .accessibilityValue(summary)
        .accessibilityIdentifier("trainingLoad.chart")
    }

    private func line(_ day: TrainingLoadDay, _ name: String, _ value: Double, dash: [CGFloat] = [])
        -> some ChartContent
    {
        LineMark(x: .value("trainingLoad.day", day.date, unit: .day), y: .value(name, value))
            .foregroundStyle(by: .value("trainingLoad.series", name))
            .lineStyle(StrokeStyle(lineWidth: 2, dash: dash))
            .interpolationMethod(.monotone)
    }

    private var summary: Text {
        guard
            let day = TrainingLoadShaping.selected(days, at: cursor, unit: .day, calendar: calendar, date: \.date)
        else { return Text("chart.empty") }
        let formattedDate = day.date.formatted(date: .abbreviated, time: .omitted)
        let ctl = Int(day.ctl.rounded())
        let atl = Int(day.atl.rounded())
        let tsb = Int(day.tsb.rounded())
        if scale == .tss {
            return Text("trainingLoad.chart.summary \(formattedDate) \(ctl) \(atl) \(tsb)")
        }
        return Text("trainingLoad.chart.summary.trimp \(formattedDate) \(ctl) \(atl) \(tsb)")
    }
}

/// The summed load per week as bars, with a VoiceOver summary of the latest week.
private struct WeeklyLoadCard: View {
    @Environment(\.calendar) private var calendar
    @State private var cursor: Date?
    let weeks: [TrainingLoadWeek]
    let scale: TrainingLoadScale

    var body: some View {
        FjordCard(spacing: 8) {
            Eyebrow(text: "trainingLoad.weekly.unit \(scale.unitName)")
            Chart(weeks, id: \.start) { week in
                BarMark(
                    x: .value("trainingLoad.week", week.start, unit: .weekOfYear),
                    y: .value("trainingLoad.weekly", week.load)
                )
                .foregroundStyle(Palette.primary)
            }
            .inspectChart(selection: $cursor, label: cursor == nil ? nil : summary)
            .frame(height: 140)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("trainingLoad.weekly"))
        .accessibilityValue(summary)
        .accessibilityIdentifier("trainingLoad.weekly")
    }

    private var summary: Text {
        guard
            let week = TrainingLoadShaping.selected(
                weeks, at: cursor, unit: .weekOfYear, calendar: calendar, date: \.start)
        else { return Text("chart.empty") }
        let formattedDate = week.start.formatted(date: .abbreviated, time: .omitted)
        let load = Int(week.load.rounded())
        if scale == .tss {
            return Text("trainingLoad.weekly.summary \(formattedDate) \(load)")
        }
        return Text("trainingLoad.weekly.summary.trimp \(formattedDate) \(load)")
    }
}

/// The load methods on the active scale and where each one's threshold comes from.
private struct MethodsCard: View {
    let methods: [LoadMethodStatus]
    let scale: TrainingLoadScale

    var body: some View {
        FjordCard(spacing: 8) {
            Eyebrow(text: "trainingLoad.methods")
            Text(scale == .tss ? "trainingLoad.methods.text" : "trainingLoad.methods.text.trimp")
                .font(.subheadline).foregroundStyle(Palette.muted)
            ForEach(methods, id: \.method) { status in
                Divider()
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: status.method.name).font(.subheadline.weight(.semibold))
                            .foregroundStyle(Palette.text)
                        Text(status.method.input).font(.caption).foregroundStyle(Palette.muted)
                    }
                    Spacer()
                    StatusBadge(
                        text: status.source.label, color: status.source == .missing ? Palette.muted : Palette.primary)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("trainingLoad.method.\(status.method.rawValue)")
            }
        }
    }
}

extension LoadMethodStatus.Method {
    /// The method's established name; not translated.
    var name: String {
        switch self {
        case .trimp: "TRIMP^exp"
        case .hrtss: "hrTSS"
        case .rtss: "rTSS"
        case .stss: "sTSS"
        case .srpe: "sRPE"
        }
    }

    var input: LocalizedStringKey {
        switch self {
        case .trimp: "trainingLoad.method.trimp"
        case .hrtss: "trainingLoad.method.hrtss"
        case .rtss: "trainingLoad.method.rtss"
        case .stss: "trainingLoad.method.stss"
        case .srpe: "trainingLoad.method.srpe"
        }
    }
}

extension LoadMethodStatus.Source {
    var label: LocalizedStringKey {
        switch self {
        case .user: "trainingLoad.source.user"
        case .estimated: "trainingLoad.source.estimated"
        case .missing: "trainingLoad.source.missing"
        case .notNeeded: "trainingLoad.source.notNeeded"
        }
    }
}
