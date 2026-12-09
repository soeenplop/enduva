import EnduvaKit
import SwiftUI

/// The measured active energy behind a target that measures activity energy (#496): the target's day (`isToday`
/// names it today), the window's average and the share counted, or which days have no data yet.
struct ActiveEnergyLine: View {
    let active: MeasuredActiveEnergy
    let isToday: Bool

    var body: some View {
        text.font(.footnote).foregroundStyle(Palette.muted)
            .accessibilityIdentifier("nutrition.targets.active")
    }

    private var text: Text {
        let (day, average, credited) = (kcal(active.todayKcal), kcal(active.averageKcal), kcal(active.creditedKcal))
        let days = active.windowDays
        if active.averageKcal == nil { return Text("nutrition.targets.active.none") }
        // Earlier days have data, the target's day none yet: not a measured zero.
        if active.todayKcal == nil {
            return Text("nutrition.targets.active.noDay \(average) \(days) \(percent) \(credited)")
        }
        if days == 1 {
            return isToday
                ? Text("nutrition.targets.active.today \(day) \(percent) \(credited)")
                : Text("nutrition.targets.active.day \(day) \(percent) \(credited)")
        }
        return isToday
            ? Text("nutrition.targets.active.window \(day) \(average) \(days) \(percent) \(credited)")
            : Text("nutrition.targets.active.windowDay \(day) \(average) \(days) \(percent) \(credited)")
    }

    private var percent: String { active.share.formatted(.percent.precision(.fractionLength(0))) }
    private func kcal(_ value: Int?) -> String { NutritionFormat.kcal(Double(value ?? 0)) }
}
