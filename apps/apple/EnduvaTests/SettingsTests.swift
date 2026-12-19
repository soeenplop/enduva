import Foundation
import Testing

@testable import Enduva

@MainActor struct SettingsTests {
    @Test func weightUsesTheSelectedUnit() {
        let locale = Locale(identifier: "en_US")
        #expect(BodyFormat.weight(kg: 80, imperial: false, locale: locale).contains("80 kg"))
        #expect(BodyFormat.weight(kg: 80, imperial: true, locale: locale).contains("176.4 lb"))
    }

    @Test func profileClearsAreExplicitAndOmittedFieldsStayAbsent() throws {
        let patch = SettingsAPI.MeUpdate(
            preferences: .init(weekStart: 7, units: .imperial, waterMl: 2500), clearFields: [.displayName, .birthDate])
        let data = try JSONEncoder().encode(patch)
        let object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(object["clearFields"] as? [String] == ["displayName", "birthDate"])
        #expect(object["heightCm"] == nil)
        #expect(object["appleStatus"] == nil)
        #expect(try JSONDecoder().decode(SettingsAPI.MeUpdate.self, from: data) == patch)
    }

    @Test func goalAdjustmentIsIndependentOfMeasuredShare() throws {
        var goal = SettingsAPI.NutritionGoalData(
            goal: .lose, paceKgPerWeek: 0.5, activitySource: .measure, activityLevel: .moderate, activeEnergyShare: 0.7)
        #expect(NutritionSettings.delta(goal) == -550)
        goal.goal = .gain
        goal.activeEnergyShare = 0
        #expect(NutritionSettings.delta(goal) == 550)
        goal.goal = .maintain
        #expect(NutritionSettings.delta(goal) == 0)
        #expect(try NutritionSettings.optionalValue("1,8") == 1.8)
        #expect(try NutritionSettings.optionalValue("") == nil)
        #expect(throws: SettingsError.self) { try NutritionSettings.optionalValue("nan") }
    }
}
