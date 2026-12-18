import Charts
import EnduvaKit
import SwiftUI

/// One exercise's personal records, its estimated 1RM per workout as a line and its volume per workout as bars
/// (task 2.10), from the finished workouts on this device.
struct ExerciseProgressView: View {
    let name: String
    @State private var period = TrainingLoadRange.allHistory
    let progress: ExerciseProgress

    var body: some View {
        CardPage {
            Text(verbatim: name).font(.manrope(24, relativeTo: .title)).foregroundStyle(Palette.text)
            records
            ChartPeriodPicker(period: $period, includeAll: true)
            let end = progress.sessions.map(\.startedAt).max() ?? .now
            let start = period.start(endingOn: end, calendar: .current)
            let visible = progress.sessions.filter { $0.startedAt >= start }
            if visible.isEmpty { Text("chart.empty") }
            let oneRepMax = ProgressChartPoint.series(visible) { $0.estOneRepMaxKg }
            if !oneRepMax.isEmpty {
                ProgressChartCard(title: "progress.oneRepMax", points: oneRepMax, bars: false)
                    .accessibilityIdentifier("progress.oneRepMax")
            }
            let volume = ProgressChartPoint.series(visible) { $0.volumeKg > 0 ? $0.volumeKg : nil }
            if !volume.isEmpty {
                ProgressChartCard(title: "progress.volume", points: volume, bars: true)
                    .accessibilityIdentifier("progress.volume")
            }
            Text("progress.methods").font(.subheadline).foregroundStyle(Palette.muted)
        }
        .navigationTitle(Text(verbatim: name))
        .navigationBarTitleDisplayMode(.inline)
    }

    private var records: some View {
        FjordCard(spacing: 12) {
            CardTitle(text: "progress.records")
            ForEach(progress.records) { record in
                LabeledContent {
                    VStack(alignment: .trailing, spacing: 2) {
                        Text(verbatim: value(record)).font(.headline.monospacedDigit()).foregroundStyle(Palette.text)
                        Text(record.achievedAt, format: .dateTime.day().month().year())
                            .font(.caption).foregroundStyle(Palette.muted)
                    }
                } label: {
                    Text(Self.recordName(record.kind)).foregroundStyle(Palette.muted)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("progress.record.\(record.kind.rawValue)")
            }
        }
    }

    private func value(_ record: ExerciseProgress.Record) -> String {
        record.kind == .maxReps
            ? String(localized: "progress.reps \(Int(record.value))") : WorkoutFormat.weight(record.value)
    }

    static func recordName(_ kind: ExerciseProgress.RecordKind) -> LocalizedStringKey {
        switch kind {
        case .maxWeight: "progress.record.maxWeight"
        case .estOneRepMax: "progress.record.estOneRepMax"
        case .maxVolumeSet: "progress.record.maxVolumeSet"
        case .maxReps: "progress.record.maxReps"
        }
    }
}

/// One workout in a progress chart. Each workout gets its own slot on the x axis, in order, so two workouts on the
/// same day stay two points or bars instead of sharing (and stacking at) one day position.
struct ProgressChartPoint: Identifiable, Equatable {
    /// The workout's slot: 0 for the oldest plotted workout.
    let id: Int
    let date: Date
    let kg: Double

    /// The sessions with a value, oldest first, one slot each.
    static func series(_ sessions: [ExerciseProgress.Session], value: (ExerciseProgress.Session) -> Double?)
        -> [Self]
    {
        sessions.compactMap { session in value(session).map { (session.startedAt, $0) } }
            .enumerated().map { Self(id: $0.offset, date: $0.element.0, kg: $0.element.1) }
    }

    /// The slots that get a date label: the first, the middle and the last, each once.
    static func labelled(count: Int) -> [Int] {
        count == 0 ? [] : Array(Set([0, count / 2, count - 1])).sorted()
    }
}

/// A per-workout series in the strength colour, with a VoiceOver summary (count, latest, best).
private struct ProgressChartCard: View {
    @State private var cursor: String?
    private var selected: Text? {
        guard let index = cursor.flatMap(Int.init), points.indices.contains(index) else { return nil }
        let point = points[index]
        return Text(
            verbatim: point.date.formatted(date: .abbreviated, time: .omitted) + " · " + WorkoutFormat.weight(point.kg))
    }
    let title: LocalizedStringKey
    let points: [ProgressChartPoint]
    let bars: Bool

    var body: some View {
        FjordCard(spacing: 8) {
            Eyebrow(text: title)
            Chart(points) { point in
                let slot = PlottableValue.value("progress.date", String(point.id))
                if bars {
                    BarMark(x: slot, y: .value(title, point.kg)).foregroundStyle(Palette.secondary)
                } else {
                    LineMark(x: slot, y: .value(title, point.kg)).foregroundStyle(Palette.secondary)
                    PointMark(x: slot, y: .value(title, point.kg)).foregroundStyle(Palette.secondary)
                }
            }
            .chartXAxis {
                AxisMarks(values: ProgressChartPoint.labelled(count: points.count).map(String.init)) { value in
                    AxisValueLabel {
                        if let slot = value.as(String.self).flatMap(Int.init), points.indices.contains(slot) {
                            Text(points[slot].date, format: .dateTime.day().month())
                        }
                    }
                }
            }
            .inspectChart(selection: $cursor, label: selected)
            .frame(height: 180)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(title))
        .accessibilityValue(
            Text(
                "progress.chart.summary \(points.count) \(WorkoutFormat.weight(points.last?.kg ?? 0)) \(WorkoutFormat.weight(points.map(\.kg).max() ?? 0))"
            ))
    }
}
