import EnduvaKit
import Foundation
import Testing

@testable import Enduva

/// The daily kcal target's breakdown (#654), from the API's numbers.
struct TargetBreakdownTests {
    private let english = Locale(identifier: "en_US")

    private func target(
        activity: NutritionTargetBreakdown.activityPayload = .init(
            source: .estimate, level: .sedentary, basis: .bmr, basisKcal: 1798, factor: 1.2, addedKcal: 359),
        goal: NutritionTargetBreakdown.goalPayload = .init(
            goal: .lose, paceKgPerWeek: 0.5, kcal: -550),
        floor: NutritionTargetBreakdown.floorPayload = .init(kcal: 1798, addedKcal: 191),
        bodyFatPercent: Double? = nil, medicationKcal: Int = 0, tdeeKcal: Int = 2157, totalKcal: Int = 1798
    ) -> DailyNutritionTarget {
        DailyNutritionTarget(
            totalKcal: totalKcal, medicationKcal: medicationKcal, bmrKcal: 1798, tdeeKcal: tdeeKcal, proteinG: 149,
            fatG: 59, carbsG: 167, proteinCapped: false,
            breakdown: .init(
                bmr: .init(
                    formula: bodyFatPercent == nil ? .mifflin_st_jeor : .katch_mcardle, sex: .male, weightKg: 83,
                    heightCm: 182, ageYears: 35, bodyFatPercent: bodyFatPercent),
                activity: activity, goal: goal, floor: floor))
    }

    private func text(_ resource: LocalizedStringResource?) -> String? {
        guard var resource else { return nil }
        resource.locale = english
        return String(localized: resource)
    }

    @Test func listsTheFloorThatRaisedTheTarget() {
        let rows = TargetBreakdownRow.rows(target(), share: nil, locale: english)
        #expect(rows.map(\.id) == ["bmr", "activity", "tdee", "goal", "floor", "total"])
        #expect(rows.map(\.kcal) == [1798, 359, 2157, -550, 191, 1798])
        #expect(text(rows[0].detail) == "Mifflin–St Jeor: 83 kg, 182 cm, 35 years, male")
        #expect(text(rows[1].detail) == "Sedentary (mostly sitting): × 1.2")
        #expect(text(rows[3].detail) == "Lose 0.5 kg per week (7,700 kcal per kg)")
        #expect(text(rows[4].detail)?.hasPrefix("The target never goes below 1,798 kcal") == true)
    }

    @Test func showsRestingEnergyTheMeasuredShareAndMedication() {
        let measured = target(
            activity: .init(
                source: .measure, level: nil, basis: .resting, basisKcal: 2100, factor: nil, addedKcal: 300),
            goal: .init(goal: .maintain, paceKgPerWeek: 0, kcal: 0), floor: .init(kcal: 1798, addedKcal: 0),
            bodyFatPercent: 18, medicationKcal: -150, tdeeKcal: 2400, totalKcal: 2250)
        let rows = TargetBreakdownRow.rows(measured, share: 0.7, locale: english)
        #expect(rows.map(\.id) == ["bmr", "resting", "activity", "tdee", "goal", "medication", "total"])
        #expect(rows.map(\.kcal) == [1798, 2100, 300, 2400, 0, -150, 2250])
        #expect(text(rows[0].detail) == "Katch–McArdle: 83 kg at 18 % body fat")
        #expect(text(rows[2].detail) == "70% of the measured active calories")
        #expect(text(rows[4].detail) == "Keep your weight")
    }

    @Test func namesTheFactorOfAMeasuredGoalWithoutData() {
        let fallback = target(
            activity: .init(source: .measure, level: nil, basis: .bmr, basisKcal: 1798, factor: 1.2, addedKcal: 359))
        let rows = TargetBreakdownRow.rows(fallback, share: 0.7, locale: english)
        #expect(text(rows[1].detail) == "No active calories from Apple Health yet: × 1.2")
    }
}
