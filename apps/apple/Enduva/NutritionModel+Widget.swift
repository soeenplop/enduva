import EnduvaKit
import Foundation

/// The Home and Lock Screen widgets' snapshot (task 3.10).
extension NutritionModel {
    /// Writes today's totals from the diary's store and, when this model has read today's targets, those targets;
    /// otherwise the ones written earlier today stay (`NutritionWidgetPublisher`).
    func publishWidget() async {
        guard let widget else { return }
        var (target, known): (DailyNutritionTarget?, Bool) = (nil, false)
        if date == diary.today, case .loaded(let targets) = targets { (target, known) = (targets.target, true) }
        await widget.publish(today: diary, target: target, targetsKnown: known)
    }
}
