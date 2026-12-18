import Charts
import EnduvaKit
import SwiftUI

struct ChartPeriodPicker: View {
    @Binding var period: TrainingLoadRange
    var includeAll = false

    var body: some View {
        Picker("trainingLoad.range", selection: $period) {
            Text("chart.week").tag(TrainingLoadRange.sevenDays)
            Text("chart.month").tag(TrainingLoadRange.thirtyDays)
            if !includeAll { Text("trainingLoad.range.sixWeeks").tag(TrainingLoadRange.sixWeeks) }
            Text("chart.quarter").tag(TrainingLoadRange.ninetyDays)
            Text("trainingLoad.range.oneYear").tag(TrainingLoadRange.oneYear)
            if includeAll { Text("chart.all").tag(TrainingLoadRange.allHistory) }
        }
        .pickerStyle(.menu)
        .frame(minHeight: 44)
    }
}

extension View {
    /// Let Charts resolve the gesture against the actual plot frame, including axes and legends.
    func inspectChart<X: Plottable>(selection: Binding<X?>, label: Text?) -> some View {
        chartXSelection(value: selection)
            .chartOverlay { proxy in
                GeometryReader { geometry in
                    if let anchor = proxy.plotFrame, let value = selection.wrappedValue,
                        let offset = proxy.position(forX: value), let label
                    {
                        let plot = geometry[anchor]
                        let cursorX = plot.minX + offset
                        let width = min(210, plot.width)
                        Rectangle().fill(Palette.muted).frame(width: 1, height: plot.height)
                            .position(x: cursorX, y: plot.midY)
                        label.font(.caption.weight(.semibold).monospacedDigit())
                            .padding(6).frame(width: width)
                            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8))
                            .position(
                                x: min(plot.maxX - width / 2, max(plot.minX + width / 2, cursorX)), y: plot.minY + 28)
                    }
                }
                .allowsHitTesting(false)
            }
    }
}

struct StreamChartGroup: View {
    let series: [ActivityChartSeries]
    let sport: ActivitySport
    @State private var cursor: Double?
    @State private var zoom: Double = 1
    @State private var offset: Double = 0

    var body: some View {
        if let end = series.compactMap({ $0.points.last?.timeS }).max(), end > 0 {
            let span = end / zoom
            let start = min(offset, end - span)
            HStack {
                Button("chart.zoomIn", systemImage: "plus.magnifyingglass") {
                    zoom *= 2
                    offset = min(end - span / 2, max(0, (cursor ?? start + span / 2) - span / 4))
                    cursor = nil
                }.disabled(span <= 20)
                Button("chart.zoomOut", systemImage: "minus.magnifyingglass") {
                    zoom /= 2
                    offset = max(0, start - span / 2)
                    cursor = nil
                }.disabled(zoom == 1)
                if zoom > 1 {
                    Button("chart.reset", systemImage: "arrow.counterclockwise") {
                        zoom = 1
                        offset = 0
                        cursor = nil
                    }
                }
                Spacer()
                Text(verbatim: "\(ActivityFormat.clock(start)) – \(ActivityFormat.clock(start + span))")
                    .font(.caption.monospacedDigit())
            }
            .labelStyle(.iconOnly).buttonStyle(.bordered)
            if zoom > 1 {
                Slider(value: $offset, in: 0...(end - span)).accessibilityLabel(Text("trainingLoad.range"))
                    .onChange(of: offset) { cursor = nil }
            }
            ForEach(series) { item in
                StreamChartCard(domain: start...(start + span), cursor: $cursor, series: item, sport: sport)
            }
        }
    }
}
