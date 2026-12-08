import EnduvaKit
import SwiftUI

/// The measured active energy behind a target that measures activity energy (#496): today, the window's average and
/// the share counted, or which days have no data yet.
struct ActiveEnergyLine: View {
    let active: MeasuredActiveEnergy

    var body: some View {
        Group {
            if active.averageKcal == nil {
                Text("nutrition.targets.active.none")
            } else if active.todayKcal == nil {
                // Earlier days have data, the target's day none yet: not a measured zero.
                Text(
                    "nutrition.targets.active.noToday \(kcal(active.averageKcal)) \(active.windowDays) \(percent) \(kcal(active.creditedKcal))"
                )
            } else if active.windowDays == 1 {
                Text("nutrition.targets.active.today \(kcal(active.todayKcal)) \(percent) \(kcal(active.creditedKcal))")
            } else {
                Text(
                    "nutrition.targets.active.window \(kcal(active.todayKcal)) \(kcal(active.averageKcal)) \(active.windowDays) \(percent) \(kcal(active.creditedKcal))"
                )
            }
        }
        .font(.footnote).foregroundStyle(Palette.muted)
        .accessibilityIdentifier("nutrition.targets.active")
    }

    private var percent: String { active.share.formatted(.percent.precision(.fractionLength(0))) }
    private func kcal(_ value: Int?) -> String { NutritionFormat.kcal(Double(value ?? 0)) }
}
