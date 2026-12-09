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

        let tiny = DiaryEntryData(
            date: "2027-01-15", meal: .snack, foodSource: .off, foodRef: "1", name: "Granola", amount: 2,
            amountUnit: .g, servingUnit: .package, servingCount: 1.0 / 250.0, nutrients: nutrients, source: .barcode)
        #expect(NutritionFormat.portion(tiny, locale: english) == "0.004 × Package · 2 g")
        #expect(NutritionFormat.portion(tiny, locale: german) == "0,004 × Packung · 2 g")

        let quickAdd = DiaryEntryData(date: "2027-01-15", meal: .dinner, nutrients: nutrients, source: .manual)
        #expect(NutritionFormat.portion(quickAdd, locale: english) == nil)
    }

    @Test func oneTwoHundredthServingKeepsItsPrecision() {
        let english = Locale(identifier: "en_US")
        let german = Locale(identifier: "de_DE")
        let count = 1.0 / 200.0
        let entry = DiaryEntryData(
            date: "2027-01-15", meal: .snack, foodSource: .off, foodRef: "1", name: "Granola", amount: 2.5,
            amountUnit: .g, servingUnit: .package, servingCount: count, nutrients: DiaryNutrients(energyKcal: 4),
            source: .barcode)
        #expect(NutritionFormat.portion(entry, locale: english) == "0.005 × Package · 2.5 g")
        #expect(NutritionFormat.portion(entry, locale: german) == "0,005 × Packung · 2,5 g")
        #expect(NutritionFormat.input(count, locale: english) == "0.005")
        #expect(NutritionFormat.input(count, locale: german) == "0,005")

        var sync = NumberFieldSync()
        sync.sync(from: count, locale: english)
        #expect(sync.text == "0.005")
        #expect(sync.handleTextChange("0.005", locale: english) == nil)
    }

    @Test func numberFieldSyncPreservesUneditedPrecisionAndHandlesUserEdits() {
        let english = Locale(identifier: "en_US")
        var sync = NumberFieldSync()
        let oneThird = 1.0 / 3.0

        // Loading a saved/remembered `1/3` formats as "0.33" without mutating the bound value.
        sync.sync(from: oneThird, locale: english)
        #expect(sync.text == "0.33")
        #expect(sync.handleTextChange("0.33", locale: english) == nil)

        // Tiny positive counts don't display as "0".
        sync.sync(from: 1.0 / 250.0, locale: english)
        #expect(sync.text == "0.004")
        #expect(sync.handleTextChange("0.004", locale: english) == nil)

        // Real user edits update the bound value, including editing back to the formatted string.
        sync.sync(from: oneThird, locale: english)
        #expect(sync.handleTextChange("0.3", locale: english) == .some(0.3))
        #expect(sync.handleTextChange("0.33", locale: english) == .some(0.33))

        // Typing a fraction keeps the user's text when the bound value reflects it back.
        #expect(sync.handleTextChange("1/3", locale: english) == .some(oneThird))
        sync.syncIfNeeded(from: oneThird, locale: english)
        #expect(sync.text == "1/3")

        // External value changes (e.g. tapping a quick pick) update display text cleanly.
        sync.syncIfNeeded(from: 0.5, locale: english)
        #expect(sync.text == "0.5")
        #expect(sync.handleTextChange("0.5", locale: english) == nil)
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
