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
                LoadChartCard(
                    days: days, scale: snapshot.scale, bands: snapshot.formBands, pending: snapshot.pending,
                    plannedLoads: snapshot.plannedLoads, incompletePlan: snapshot.incompletePlan
                )
                .id(range)
                WeeklyLoadCard(weeks: TrainingLoadShaping.weekly(days, calendar: calendar), scale: snapshot.scale)
                MethodsCard(methods: snapshot.methods, scale: snapshot.scale)
            } else {
                FjordCard { TrainingLoadStatus(state: model.state, consents: consents) { await model.load(fetch) } }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.load(fetch) }
        .refreshingTrainingLoad(model, fetch: fetch)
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

    let bands: TrainingLoadFormBands
    let pending: Bool
    @State private var changes: [Date: Double] = [:]
    let plannedLoads: [Date: Double]
    let incompletePlan: Bool

    private var future: [TrainingLoadDay] {
        guard !pending, let last = days.last, calendar.isDateInToday(last.date) else { return [] }
        return TrainingLoadShaping.forecast(
            after: last, calendar: calendar, plannedLoads: plannedLoads, overrides: changes)
    }

    private var selected: TrainingLoadDay? {
        TrainingLoadShaping.selected(
            days + future, at: cursor ?? days.last?.date, unit: .day, calendar: calendar, date: \.date) ?? days.last
    }

    private func form(_ value: Double) -> Text {
        if value > bands.fresh { return Text("home.form.fresh").foregroundColor(.green) }
        if value < bands.fatigued { return Text("home.form.fatigued").foregroundColor(Palette.danger) }
        return Text("home.form.balanced").foregroundColor(Palette.primary)
    }

    var body: some View {
        let names = (
            ctl: String(localized: "trainingLoad.ctl"), atl: String(localized: "trainingLoad.atl"),
            tsb: String(localized: "trainingLoad.tsb")
        )
        FjordCard(spacing: 8) {
            Eyebrow(text: "trainingLoad.chart")
            if let day = selected {
                HStack {
                    Text(day.date, style: .date)
                    if let last = days.last, day.date > last.date {
                        if changes.isEmpty { Text("load.forecast") } else { Text("load.simulation") }
                    }
                    Spacer()
                    form(day.tsb)
                }.font(.caption.weight(.semibold))
                TrainingLoadFigures(day: day)
                if let last = days.last, day.date > last.date {
                    Text(verbatim: day.load.formatted(.number.precision(.fractionLength(0))) + " " + scale.unitName)
                        .font(.caption)
                }
            }
            let forecast = future
            let values = (days + forecast).flatMap { [$0.ctl, $0.atl, $0.tsb] }
            let lower = min(values.min() ?? 0, bands.fatigued - 5)
            let upper = max(values.max() ?? 0, bands.fresh + 5)
            Chart {
                band(lower, bands.fatigued, Palette.danger)
                band(bands.fatigued, bands.fresh, Palette.primary)
                band(bands.fresh, upper, .green)
                ForEach(days, id: \.date) { day in
                    line(day, names.ctl, day.ctl)
                    line(day, names.atl, day.atl, dash: [6, 3])
                    line(day, names.tsb, day.tsb, dash: [2, 3])
                }
                if let last = days.last, !forecast.isEmpty {
                    RuleMark(x: .value("trainingLoad.day", last.date, unit: .day)).foregroundStyle(Palette.muted)
                    ForEach([last] + forecast, id: \.date) { day in
                        line(day, names.ctl, day.ctl, dash: [5, 4], projected: true)
                        line(day, names.atl, day.atl, dash: [5, 4], projected: true)
                        line(day, names.tsb, day.tsb, dash: [5, 4], projected: true)
                    }
                }
            }
            .chartForegroundStyleScale([
                names.ctl: Palette.primary, names.atl: Palette.accent, names.tsb: Palette.secondary,
            ])
            .inspectChart(selection: $cursor, label: cursor == nil ? nil : summary)
            .frame(height: 220)
            HStack {
                form(bands.fatigued - 1)
                form(0)
                form(bands.fresh + 1)
            }.font(.caption)
            if !forecast.isEmpty {
                (changes.isEmpty
                    ? (plannedLoads.isEmpty ? Text("load.scenario") : Text("load.plan")) : Text("load.simulation"))
                    .font(.footnote).foregroundStyle(
                        Palette.muted)
            }
            if let day = selected {
                if incompletePlan {
                    Text("load.incomplete").font(.footnote).foregroundStyle(Palette.muted)
                }
                let timeline = days + forecast
                Slider(
                    value: Binding(
                        get: { Double(timeline.firstIndex(of: day) ?? 0) },
                        set: { cursor = timeline[min(Int($0), timeline.count - 1)].date }),
                    in: 0...Double(max(1, timeline.count - 1)), step: 1
                )
                .disabled(timeline.count < 2)
                .accessibilityLabel(Text("load.day"))
                .accessibilityValue(summary)
                if let first = forecast.first, let last = days.last {
                    if day.date > last.date,
                        let baseline = TrainingLoadShaping.forecast(
                            after: last, calendar: calendar, plannedLoads: plannedLoads
                        ).first(where: { $0.date == day.date })
                    {
                        LoadSimulationControls(day: day, baseline: baseline, unit: scale.unitName, changes: $changes)
                    } else {
                        Button("load.simulate") { cursor = first.date }
                    }
                    if !changes.isEmpty {
                        Button("load.reset") { changes.removeAll() }
                    }
                    Text("load.preview").font(.footnote).foregroundStyle(Palette.muted)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("trainingLoad.chart"))
        .accessibilityValue(summary)
        .onChange(of: plannedLoads) { changes.removeAll() }
        .onChange(of: scale) { changes.removeAll() }
        .onChange(of: days.last?.date) { changes.removeAll() }
        .accessibilityIdentifier("trainingLoad.chart")
    }

    private func band(_ start: Double, _ end: Double, _ color: Color) -> some ChartContent {
        RectangleMark(yStart: .value("trainingLoad.tsb", start), yEnd: .value("trainingLoad.tsb", end)).foregroundStyle(
            color.opacity(0.10))
    }

    private func line(
        _ day: TrainingLoadDay, _ name: String, _ value: Double, dash: [CGFloat] = [], projected: Bool = false
    )
        -> some ChartContent
    {
        LineMark(
            x: .value("trainingLoad.day", day.date, unit: .day), y: .value(name, value),
            series: .value("trainingLoad.series", name + (projected ? "-forecast" : ""))
        )
        .foregroundStyle(by: .value("trainingLoad.series", name))
        .lineStyle(StrokeStyle(lineWidth: 2, dash: dash))
        .opacity(projected ? 0.65 : 1)
        .interpolationMethod(.linear)
    }

    private var summary: Text {
        guard
            let day = selected
        else { return Text("chart.empty") }
        let date = day.date.formatted(date: .abbreviated, time: .omitted)
        let formattedDate =
            day.date > (days.last?.date ?? day.date)
            ? (changes.isEmpty ? String(localized: "load.forecast") : String(localized: "load.simulation")) + " · "
                + date : date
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
