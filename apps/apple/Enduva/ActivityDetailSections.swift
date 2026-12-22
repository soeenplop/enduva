import Charts
import EnduvaKit
import MapKit
import SwiftUI

/// The route on a map, framed to fit; not interactive, so it doesn't catch the page's scrolling.
struct RouteMapCard: View {
    let route: [RoutePoint]

    var body: some View {
        let coordinates = route.map { CLLocationCoordinate2D(latitude: $0.latitude, longitude: $0.longitude) }
        let rect = MKPolyline(coordinates: coordinates, count: coordinates.count).boundingMapRect
        let padding = max(rect.width, rect.height) * 0.15 + 200
        Map(initialPosition: .rect(rect.insetBy(dx: -padding, dy: -padding)), interactionModes: []) {
            MapPolyline(coordinates: coordinates).stroke(Palette.primary, lineWidth: 4)
        }
        .frame(height: 220)
        .clipShape(.rect(cornerRadius: 12))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("activity.map"))
        .accessibilityIdentifier("activity.map")
    }
}

/// One stream over the activity's time, with the axis labelled in the series' unit.
struct StreamChartCard: View {
    let domain: ClosedRange<Double>
    @Binding var cursor: Double?
    let series: ActivityChartSeries
    let sport: ActivitySport

    var body: some View {
        FjordCard(spacing: 8) {
            Eyebrow(text: LocalizedStringKey(title))
            let visible = self.visible
            if visible.isEmpty {
                Text("chart.empty").foregroundStyle(Palette.muted)
            } else {
                Chart(visible, id: \.timeS) { point in
                    if visible.count == 1 {
                        PointMark(x: .value("activity.splits.time", point.timeS), y: .value(title, point.value))
                            .foregroundStyle(Palette.primary)
                    } else {
                        LineMark(x: .value("activity.splits.time", point.timeS), y: .value(title, point.value))
                            .foregroundStyle(Palette.primary)
                            .interpolationMethod(.monotone)
                    }
                }
                .chartXScale(domain: domain)
                .inspectChart(selection: $cursor, label: selected)
                .chartYScale(domain: .automatic(includesZero: false, reversed: series.kind == .pace))
                .chartXAxis {
                    AxisMarks(values: .automatic(desiredCount: 4)) { value in
                        AxisGridLine()
                        AxisValueLabel { Text(verbatim: value.as(Double.self).map(ActivityFormat.clock) ?? "") }
                    }
                }
                .chartYAxis {
                    AxisMarks(values: .automatic(desiredCount: 4)) { value in
                        AxisGridLine()
                        AxisValueLabel { Text(verbatim: value.as(Double.self).map(label) ?? "") }
                    }
                }
                .frame(height: 160)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(title))
        .accessibilityValue(summary)
        .accessibilityIdentifier("activity.chart.\(series.kind.rawValue)")
    }

    private var visible: [ActivityChartSeries.Point] { series.samples(in: domain) }

    private var selected: Text? {
        guard let cursor, let point = visible.min(by: { abs($0.timeS - cursor) < abs($1.timeS - cursor) })
        else { return nil }
        return Text(verbatim: "\(ActivityFormat.clock(point.timeS)) · \(spoken(point.value))")
    }

    /// Pace per km, per 100 m for swims.
    private var paceUnit: String { sport == .swim_pool || sport == .swim_open_water ? "min/100 m" : "min/km" }

    /// Resolved up front: Charts keys the axis by this label, which must hash stably (an interpolated
    /// `LocalizedStringKey` doesn't).
    private var title: String {
        switch series.kind {
        case .pace: String(localized: "activity.chart.pace \(paceUnit)")
        case .speed: String(localized: "activity.chart.speed")
        case .heartRate: String(localized: "activity.chart.heartRate")
        case .elevation: String(localized: "activity.chart.elevation")
        }
    }

    private func label(_ value: Double) -> String {
        switch series.kind {
        case .pace: ActivityFormat.clock(value)
        case .speed: "\(Int(value.rounded())) km/h"
        case .heartRate: ActivityFormat.heartRate(value)
        case .elevation: "\(Int(value.rounded())) m"
        }
    }

    /// For VoiceOver, which can't read the chart: the average and the range, each with its unit.
    private var summary: Text {
        let values = visible.map(\.value)
        guard let low = values.min(), let high = values.max() else { return Text("chart.empty") }
        let average = values.reduce(0, +) / Double(values.count)
        return Text("activity.chart.summary \(spoken(average)) \(spoken(low)) \(spoken(high))")
    }

    private func spoken(_ value: Double) -> String {
        series.kind == .pace ? "\(ActivityFormat.clock(value)) \(paceUnit)" : label(value)
    }
}

/// The 1 km splits as a table: number, distance, time, pace (speed for rides) and average heart rate.
struct SplitsCard: View {
    let rows: [ActivitySplitRow]
    let sport: ActivitySport

    var body: some View {
        FjordCard(spacing: 8) {
            Eyebrow(text: "activity.splits")
            VStack(spacing: 8) {
                row(
                    Text(verbatim: "#"), Text("activity.splits.distance"), Text("activity.splits.time"),
                    Text(ActivityFormat.showsSpeed(sport) ? "activity.splits.speed" : "activity.splits.pace"),
                    Text("activity.splits.heartRate")
                )
                .font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
                .accessibilityHidden(true)
                ForEach(rows) { split in
                    Divider()
                    row(
                        Text(verbatim: "\(split.number)"),
                        Text(verbatim: ActivityFormat.distance(split.distanceM, sport: sport)),
                        Text(verbatim: ActivityFormat.clock(split.timeS)),
                        Text(verbatim: split.speedMps.map { ActivityFormat.pace(speedMps: $0, sport: sport) } ?? "—"),
                        Text(verbatim: split.avgHeartRate.map(ActivityFormat.heartRate) ?? "—")
                    )
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("activity.split")
                }
            }
            .font(.subheadline).monospacedDigit().foregroundStyle(Palette.text)
        }
    }

    /// One line of the table: a narrow number column, three even ones and the heart rate on the right.
    private func row(_ number: Text, _ distance: Text, _ time: Text, _ pace: Text, _ heartRate: Text) -> some View {
        HStack(spacing: 12) {
            number.frame(width: 24, alignment: .leading)
            distance.frame(maxWidth: .infinity, alignment: .leading)
            time.frame(maxWidth: .infinity, alignment: .leading)
            pace.frame(maxWidth: .infinity, alignment: .leading)
            heartRate.frame(maxWidth: .infinity, alignment: .trailing)
        }
    }
}

/// Per-activity training-load transparency card (#699): value, active unit, method, estimate badge and thresholds used.
struct ActivityLoadCard: View {
    let load: ActivityLoadDetail

    var body: some View {
        FjordCard(spacing: 8) {
            HStack {
                Eyebrow(text: "trainingLoad.title")
                Spacer()
                if load.value != nil, load.isEstimate {
                    StatusBadge(text: "trainingLoad.source.estimated", color: Palette.muted)
                }
            }
            if let value = load.value, let method = load.method {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(verbatim: "\(Int(value.rounded())) \(load.scale.unitName)")
                        .font(.manrope(22, relativeTo: .title2)).monospacedDigit().foregroundStyle(Palette.primary)
                    methodText(method).font(.subheadline).foregroundStyle(Palette.muted)
                }
                if !load.thresholds.isEmpty {
                    Text("activity.load.thresholds \(thresholdsSummary)")
                        .font(.caption).foregroundStyle(Palette.muted).monospacedDigit()
                }
            } else {
                Text("activity.load.unscored").font(.subheadline).foregroundStyle(Palette.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("activity.trainingLoad")
    }

    private func methodText(_ method: String) -> Text {
        switch method {
        case "trimp": Text("activity.load.method.trimp")
        case "hrtss": Text("activity.load.method.hrtss")
        case "rtss": Text("activity.load.method.rtss")
        case "stss": Text("activity.load.method.stss")
        case "srpe_if": Text("activity.load.method.srpe")
        default: Text(verbatim: method)
        }
    }

    private var thresholdsSummary: String {
        let estMark = String(localized: "activity.load.estimatedMark")
        return load.thresholds.map { entry in
            let name = Self.thresholdName(entry.key)
            let formatted = ThresholdsFormat.formatValue(key: entry.key, value: entry.value)
            return entry.isEstimate ? "\(name) \(formatted) \(estMark)" : "\(name) \(formatted)"
        }
        .joined(separator: ", ")
    }

    private static func thresholdName(_ key: String) -> String {
        switch key {
        case "hrMax": String(localized: "thresholds.short.hrMax")
        case "hrRest": String(localized: "thresholds.short.hrRest")
        case "lthr": String(localized: "thresholds.short.lthr")
        case "thresholdSpeedMps": String(localized: "thresholds.short.pace")
        case "cssMps": String(localized: "thresholds.short.css")
        default: key
        }
    }
}
