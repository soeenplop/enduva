import EnduvaKit
import Foundation
import Testing

@testable import Enduva

struct NutritionFormatTests {
    @Test func portionFormatsFractionalAndWholeServingCounts() {
        let english = Locale(identifier: "en_US")
        let german = Locale(identifier: "de_DE")
        let nutrients = DiaryNutrients(energyKcal: 200)

        let quarter = DiaryEntryData(
            date: "2027-01-15", meal: .snack, foodSource: .off, foodRef: "1", name: "Granola", amount: 125,
            amountUnit: .g, servingUnit: .package, servingCount: 0.25, nutrients: nutrients, source: .barcode)
        #expect(NutritionFormat.portion(quarter, locale: english) == "0.25 × Package · 125 g")
        #expect(NutritionFormat.portion(quarter, locale: german) == "0,25 × Packung · 125 g")

        let half = DiaryEntryData(
            date: "2027-01-15", meal: .snack, foodSource: .off, foodRef: "1", name: "Granola", amount: 250,
            amountUnit: .g, servingUnit: .package, servingCount: 0.5, nutrients: nutrients, source: .barcode)
        #expect(NutritionFormat.portion(half, locale: english) == "0.5 × Package · 250 g")

        let whole = DiaryEntryData(
            date: "2027-01-15", meal: .breakfast, foodSource: .off, foodRef: "1", name: "Oat milk", amount: 250,
            amountUnit: .ml, servingUnit: .portion, servingCount: 1, nutrients: nutrients, source: .barcode)
        #expect(NutritionFormat.portion(whole, locale: english) == "1 × Portion · 250 ml")

        let two = DiaryEntryData(
            date: "2027-01-15", meal: .lunch, foodSource: .bls, foodRef: "2", name: "Bread", amount: 80,
            amountUnit: .g, servingUnit: .slice, servingCount: 2, nutrients: nutrients, source: .manual)
        #expect(NutritionFormat.portion(two, locale: english) == "2 × Slice · 80 g")

        let quickAdd = DiaryEntryData(date: "2027-01-15", meal: .dinner, nutrients: nutrients, source: .manual)
        #expect(NutritionFormat.portion(quickAdd, locale: english) == nil)
    }

    @Test func numberFieldParsesZeroDecimalsAndFractions() {
        let english = Locale(identifier: "en_US")
        #expect(NumberField.parse("0", locale: english) == 0)
        #expect(NumberField.parse("0.0", locale: english) == 0)
        #expect(NumberField.parse("0,0", locale: english) == 0)
        #expect(NumberField.parse("1/2", locale: english) == 0.5)
        #expect(NumberField.parse("¼", locale: english) == 0.25)
        #expect(NumberField.parse("0,5", locale: english) == 0.5)
        #expect(NumberField.parse("1 1/2", locale: english) == 1.5)
        #expect(NumberField.parse("1¼", locale: english) == 1.25)
        #expect(NumberField.parse("", locale: english) == nil)
        #expect(NumberField.parse("-1", locale: english) == nil)
        #expect(NumberField.parse("1/0", locale: english) == nil)
        #expect(NumberField.parse("1/2 abc", locale: english) == nil)
    }
}
