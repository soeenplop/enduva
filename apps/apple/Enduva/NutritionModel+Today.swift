import EnduvaKit
import Foundation

/// Today's nutrition for the Today tab (#674).
extension NutritionModel {
    /// Today's diary day from the store and today's targets, whichever day the diary shows: the targets it has read
    /// for today, else read now. Nil if the store can't be read.
    func today() async -> HomeNutrition? {
        let today = diary.today
        guard let day = try? await diary.day(today) else { return nil }
        if date == today, case .loaded(let targets) = targets { return HomeNutrition(day: day, target: targets.target) }
        let target = try? await remote.targets(date: today).target
        return HomeNutrition(day: day, target: target)
    }
}
