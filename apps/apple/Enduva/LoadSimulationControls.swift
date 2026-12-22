import EnduvaKit
import SwiftUI

struct LoadSimulationControls: View {
    let day: TrainingLoadDay
    let baseline: TrainingLoadDay
    let unit: String
    @Binding var changes: [Date: Double]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("load.baseline").font(.caption)
            Text(
                verbatim:
                    "\(Int(baseline.load.rounded())) \(unit) · CTL \(Int(baseline.ctl.rounded())) · ATL \(Int(baseline.atl.rounded())) · TSB \(Int(baseline.tsb.rounded()))"
            )
            .font(.caption.monospacedDigit())
            ViewThatFits(in: .horizontal) {
                HStack { actions }
                VStack(alignment: .leading) { actions }
            }
            .buttonStyle(.bordered)
        }
    }

    @ViewBuilder private var actions: some View {
        Button("load.rest") { update(0) }.disabled(day.load == 0)
        Button {
            update(max(0, day.load - 10))
        } label: {
            Text(verbatim: "−10 " + unit)
        }
        .disabled(day.load == 0)
        Button {
            update(day.load + 10)
        } label: {
            Text(verbatim: "+10 " + unit)
        }
    }

    private func update(_ load: Double) {
        changes[day.date] = abs(load - baseline.load) < 1e-8 ? nil : load
    }
}
