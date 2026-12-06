import Charts
import EnduvaKit
import SwiftUI

/// One exercise's personal records, its estimated 1RM per workout as a line and its volume per workout as bars
/// (task 2.10), from the finished workouts on this device.
struct ExerciseProgressView: View {
    let name: String
    let progress: ExerciseProgress

    var body: some View {
        CardPage {
            Text(verbatim: name).font(.manrope(24, relativeTo: .title)).foregroundStyle(Palette.text)
            records
            let oneRepMax = progress.sessions.compactMap { s in s.estOneRepMaxKg.map { (s.startedAt, $0) } }
            if !oneRepMax.isEmpty {
                ProgressChartCard(title: "progress.oneRepMax", points: oneRepMax, bars: false)
                    .accessibilityIdentifier("progress.oneRepMax")
            }
            let volume = progress.sessions.filter { $0.volumeKg > 0 }.map { ($0.startedAt, $0.volumeKg) }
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

/// A per-workout series in the strength colour, with a VoiceOver summary (count, latest, best).
private struct ProgressChartCard: View {
    let title: LocalizedStringKey
    let points: [(date: Date, kg: Double)]
    let bars: Bool

    var body: some View {
        FjordCard(spacing: 8) {
            Eyebrow(text: title)
            Chart(points.indices, id: \.self) { index in
                let point = points[index]
                if bars {
                    BarMark(x: .value("progress.date", point.date, unit: .day), y: .value(title, point.kg))
                        .foregroundStyle(Palette.secondary)
                } else {
                    LineMark(x: .value("progress.date", point.date, unit: .day), y: .value(title, point.kg))
                        .foregroundStyle(Palette.secondary)
                    PointMark(x: .value("progress.date", point.date, unit: .day), y: .value(title, point.kg))
                        .foregroundStyle(Palette.secondary)
                }
            }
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
