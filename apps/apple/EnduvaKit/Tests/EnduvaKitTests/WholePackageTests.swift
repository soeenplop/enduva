import Foundation
import Testing

@testable import EnduvaKit

/// The "whole package" amount option when logging a food (issue #676).
@Suite struct WholePackageTests {
    let nutella = LoggableFood(
        source: .off, ref: "3017620422003", name: "Nutella", brand: nil, basis: .g,
        nutrients: DiaryNutrients(energyKcal: 539, protein: 6.3),
        servings: [.init(unit: .portion, grams: 15), .init(unit: .package, grams: 400)])

    @Test func isOnePackageServingWithItsAmount() {
        #expect(Portion.wholePackageAmount(of: nutella) == 400)
        #expect(Portion.wholePackage == .serving(.package, count: 1))
        let milk = LoggableFood(
            source: .off, ref: "M1", name: "Milk", brand: nil, basis: .ml, nutrients: DiaryNutrients(),
            servings: [.init(unit: .package, grams: 1000)])
        #expect(Portion.wholePackageAmount(of: milk) == 1000)
    }

    @Test func isUnavailableWithoutAKnownPackageSize() {
        let apple = LoggableFood(
            source: .bls, ref: "F1", name: "Apple", brand: nil, basis: .g, nutrients: DiaryNutrients(),
            servings: [.init(unit: .piece, grams: 150)])
        let empty = LoggableFood(
            source: .off, ref: "E1", name: "Empty", brand: nil, basis: .g, nutrients: DiaryNutrients(),
            servings: [.init(unit: .package, grams: 0)])
        #expect(Portion.wholePackageAmount(of: apple) == nil)
        #expect(Portion.wholePackageAmount(of: empty) == nil)
    }

    @Test func logsTheNutrientsOfTheWholePackage() throws {
        let amount = try #require(Portion.wholePackageAmount(of: nutella))
        let snapshot = DiaryMath.snapshot(per100: nutella.nutrients, amount: amount)
        #expect(snapshot.energyKcal == 2156 && snapshot.protein == 25.2)
    }

    @Test func recognisesExactlyOnePackage() {
        #expect(Portion.isWholePackage(unit: .package, count: 1))
        #expect(!Portion.isWholePackage(unit: .package, count: 0.5))
        #expect(!Portion.isWholePackage(unit: .portion, count: 1))
        #expect(!Portion.isWholePackage(unit: nil, count: 1))
        #expect(!Portion.isWholePackage(unit: .package, count: nil))
    }
}
