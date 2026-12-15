import EnduvaKit
import Foundation

/// The Home and Lock Screen widgets' snapshot (task 3.10).
extension NutritionModel {
    /// Writes today's totals and targets for the widgets, also while another day is shown. Unknown targets keep the
    /// ones written earlier today (`NutritionWidgetPublisher`).
    func publishWidget() async {
        guard let widget else { return }
        let today = diary.today
        let shown = date == today
        guard let todays = shown ? day : try? await diary.day(today) else { return }
        var target: DailyNutritionTarget?
        if shown, case .loaded(let targets) = targets { target = targets.target }
        widget.publish(NutritionWidgetSnapshot(account: diary.account, day: todays, target: target))
    }
}
