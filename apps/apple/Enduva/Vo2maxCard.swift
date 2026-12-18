import Charts
import EnduvaKit
import SwiftUI

/// The Training tab's VO2max card: the latest value and the year's trend. Apple Health values and the server's
/// estimates are told apart by colour and legend, and an estimated latest value says so.
struct Vo2maxCard: View {
    typealias Fetch = @MainActor () async throws -> [Vo2maxPoint]

    enum LoadState: Equatable {
        case loading
        case loaded([Vo2maxPoint])
        case failed
        /// No active `health_data` consent: the server hides the trend.
        case consentRequired
    }

    @State private var period = TrainingLoadRange.oneYear
    let fetch: Fetch
    /// Counts finished activity syncs; new readings and estimates arrive with them, so the trend reloads.
    let activitySyncs: Int
    /// For the consent hint's link to the consent settings.
    var consents: ConsentsModel?

    @State private var state = LoadState.loading
    /// Counts retries; with `activitySyncs` it keys the one load task, so a newer load cancels the older one and an
    /// older response can never land last.
    @State private var retries = 0

    var body: some View {
        FjordCard(spacing: 8) {
            Eyebrow(text: "vo2max.title")
            switch state {
            case .loading:
                ProgressView().frame(maxWidth: .infinity)
            case .failed:
                Text("vo2max.failed").font(.subheadline).foregroundStyle(Palette.muted)
                Button("trainingLoad.retry") { retries += 1 }
                    .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
            case .consentRequired:
                HealthDataConsentHint(text: "vo2max.consentRequired", consents: consents)
            case .loaded(let points):
                if let latest = points.last {
                    Vo2maxLatest(point: latest)
                    ChartPeriodPicker(period: $period)
                    let start = period.start(endingOn: .now, calendar: .current)
                    let visible = points.filter { $0.date >= start }
                    if visible.isEmpty { Text("chart.empty") } else { Vo2maxChart(points: visible) }
                    if points.contains(where: \.isEstimate) {
                        Text("vo2max.estimate.note").font(.caption).foregroundStyle(Palette.muted)
                    }
                } else {
                    Text("vo2max.empty").font(.subheadline).foregroundStyle(Palette.muted)
                }
            }
        }
        .accessibilityIdentifier("vo2max.card")
        .task(id: [activitySyncs, retries]) { await load() }
    }

    /// Loads the trend; a cancelled load (the view left, or the session ended) keeps what is shown.
    private func load() async {
        if state == .failed || state == .consentRequired { state = .loading }
        do {
            let points = try await fetch()
            guard !Task.isCancelled else { return }
            state = .loaded(points)
        } catch let error as Vo2maxUnavailable where error.consentRequired {
            if !Task.isCancelled { state = .consentRequired }
        } catch {
            if !(Task.isCancelled || error is CancellationError) { state = .failed }
        }
    }
}

/// The latest value with its unit and, for an estimate, a badge.
private struct Vo2maxLatest: View {
    let point: Vo2maxPoint

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(point.value, format: .number.precision(.fractionLength(1)))
                .font(.manrope(24, relativeTo: .title)).monospacedDigit().foregroundStyle(Palette.text)
            Text("vo2max.unit").font(.caption).foregroundStyle(Palette.muted)
            Spacer()
            if point.isEstimate { StatusBadge(text: "vo2max.source.estimate", color: Palette.accent) }
        }
        .accessibilityElement(children: .combine)
    }
}

/// The days as points on a line, coloured by source, with a VoiceOver summary of the latest day.
private struct Vo2maxChart: View {
    @State private var cursor: Date?
    let points: [Vo2maxPoint]

    var body: some View {
        let apple = String(localized: "vo2max.source.apple")
        let estimate = String(localized: "vo2max.source.estimate")
        Chart(points, id: \.date) { point in
            LineMark(x: .value("vo2max.day", point.date, unit: .day), y: .value("vo2max.title", point.value))
                .foregroundStyle(Palette.border)
                .interpolationMethod(.monotone)
            PointMark(x: .value("vo2max.day", point.date, unit: .day), y: .value("vo2max.title", point.value))
                .foregroundStyle(by: .value("vo2max.source", point.isEstimate ? estimate : apple))
                .symbol(by: .value("vo2max.source", point.isEstimate ? estimate : apple))
        }
        .chartForegroundStyleScale([apple: Palette.primary, estimate: Palette.accent])
        .chartYScale(domain: .automatic(includesZero: false))
        .inspectChart(selection: $cursor, label: cursor == nil ? nil : summary)
        .frame(height: 160)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("vo2max.title"))
        .accessibilityValue(summary)
    }

    private var summary: Text {
        guard
            let point = cursor.flatMap({ date in
                points.min { abs($0.date.timeIntervalSince(date)) < abs($1.date.timeIntervalSince(date)) }
            }) ?? points.last
        else { return Text("vo2max.empty") }
        let day = point.date.formatted(date: .abbreviated, time: .omitted)
        let value = point.value.formatted(.number.precision(.fractionLength(1)))
        let source =
            point.isEstimate ? String(localized: "vo2max.source.estimate") : String(localized: "vo2max.source.apple")
        return Text("vo2max.chart.summary \(day) \(value) \(source)")
    }
}

#Preview {
    let points = (0..<40).map { offset in
        Vo2maxPoint(
            date: Calendar.current.date(byAdding: .day, value: offset * 3 - 120, to: .now) ?? .now,
            value: 46 + Double(offset % 7) * 0.4, isEstimate: offset % 4 == 0)
    }
    Vo2maxCard(fetch: { points }, activitySyncs: 0).padding()
}
