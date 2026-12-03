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
    let series: ActivityChartSeries
    let sport: ActivitySport

    var body: some View {
        FjordCard(spacing: 8) {
            Eyebrow(text: title)
            Chart(series.points, id: \.timeS) { point in
                LineMark(x: .value("activity.splits.time", point.timeS), y: .value(title, point.value))
                    .foregroundStyle(Palette.primary)
                    .interpolationMethod(.monotone)
            }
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
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(title))
        .accessibilityIdentifier("activity.chart.\(series.kind.rawValue)")
    }

    private var title: LocalizedStringKey {
        switch series.kind {
        case .pace: "activity.chart.pace"
        case .speed: "activity.chart.speed"
        case .heartRate: "activity.chart.heartRate"
        case .elevation: "activity.chart.elevation"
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
                    Text(sport == .ride ? "activity.splits.speed" : "activity.splits.pace"),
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
