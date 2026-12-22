import XCTest

/// The nutrition diary on the fixture store (`NutritionFixtures`): offline logging that syncs on reconnect, the catalog
/// and targets online, and the consent hint.
final class NutritionDiaryUITests: XCTestCase {
    private func launch(_ extra: [String] = []) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments =
            ["-ui-test-nutrition-fixtures", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"] + extra
        app.launch()
        return app
    }

    private func waitForLabel(
        _ element: XCUIElement, _ label: String, file: StaticString = #filePath, line: UInt = #line
    ) {
        let expectation = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label == %@", label), object: element)
        XCTAssertEqual(
            XCTWaiter.wait(for: [expectation], timeout: 10), .completed, element.label, file: file, line: line)
    }

    /// Replaces a field's text: a double tap selects a number already there, so typing replaces it.
    private func replace(_ field: XCUIElement, with text: String) {
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        let current = (field.value as? String) ?? ""
        if current.isEmpty || current == field.placeholderValue {
            field.tap()
        } else {
            field.doubleTap()
        }
        field.typeText(text)
        XCTAssertEqual(field.value as? String, text)
    }

    @MainActor func testAddsEditsAndDeletesOfflineAndSyncsOnReconnect() {
        let app = launch()
        let total = app.staticTexts["nutrition.total.kcal"]
        XCTAssertTrue(total.waitForExistence(timeout: 10))

        // Quick-add to dinner, offline.
        app.buttons["nutrition.add.dinner"].tap()
        let quickAdd = app.buttons["nutrition.quickAdd.open"]
        XCTAssertTrue(quickAdd.waitForExistence(timeout: 5))
        quickAdd.tap()
        replace(app.textFields["nutrition.quickAdd.name"], with: "Pizza")
        replace(app.textFields["nutrition.kcalField"], with: "800")
        app.buttons["nutrition.quickAdd.add"].tap()
        waitForLabel(total, "800")

        app.buttons["nutrition.water.add250"].tap()
        waitForLabel(app.staticTexts["nutrition.water.total"], "250 ml")

        // Edit, then delete.
        app.buttons["nutrition.entry"].firstMatch.tap()
        replace(app.textFields["nutrition.kcalField"], with: "900")
        app.buttons["nutrition.entry.save"].tap()
        waitForLabel(total, "900")
        app.buttons["nutrition.entry"].firstMatch.tap()
        let delete = app.buttons["nutrition.entry.delete"]
        XCTAssertTrue(delete.waitForExistence(timeout: 5))
        delete.tap()
        waitForLabel(total, "0")

        // Offline: the changes wait in the outbox; reconnecting sends them.
        let pending = app.staticTexts["fixture.pending"]
        let queued = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label MATCHES 'pending [1-9][0-9]*'"), object: pending)
        XCTAssertEqual(XCTWaiter.wait(for: [queued], timeout: 10), .completed, pending.label)
        app.buttons["fixture.reconnect"].tap()
        waitForLabel(pending, "pending 0")
    }

    @MainActor func testLogsAWeightForTargetsAndAFoodFromTheCatalog() {
        let app = launch()
        XCTAssertTrue(app.buttons["fixture.reconnect"].waitForExistence(timeout: 10))
        app.buttons["fixture.reconnect"].tap()

        // The targets lack a weight until one is logged.
        let logWeight = app.buttons["nutrition.targets.logWeight"]
        XCTAssertTrue(logWeight.waitForExistence(timeout: 10))
        logWeight.tap()
        replace(app.textFields["nutrition.weight.field"], with: "72.5")
        app.buttons["nutrition.weight.save"].tap()
        let target = app.staticTexts["nutrition.target.kcal"]
        XCTAssertTrue(target.waitForExistence(timeout: 10))
        XCTAssertTrue(target.label.contains("2,400"), target.label)

        // Search the catalog and log two portions of 40 g.
        app.buttons["nutrition.add.breakfast"].tap()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("oats")
        let oats = app.buttons["nutrition.food"].firstMatch
        XCTAssertTrue(oats.waitForExistence(timeout: 10))
        oats.tap()
        let preview = app.staticTexts["nutrition.preview.kcal"]
        XCTAssertTrue(preview.waitForExistence(timeout: 10))
        XCTAssertTrue(preview.label.hasSuffix("149 kcal"), preview.label)
        replace(app.textFields["nutrition.amount"], with: "2")
        let recomputed = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label ENDSWITH '298 kcal'"), object: preview)
        XCTAssertEqual(XCTWaiter.wait(for: [recomputed], timeout: 10), .completed, preview.label)
        app.buttons["nutrition.amount.add"].tap()
        let total = app.staticTexts["nutrition.total.kcal"]
        waitForLabel(total, "298")

        // A new amount recomputes the snapshot.
        app.buttons["nutrition.entry"].firstMatch.tap()
        replace(app.textFields["nutrition.amount"], with: "1")
        app.buttons["nutrition.entry.save"].tap()
        waitForLabel(total, "149")
    }

    @MainActor func testScanningABarcodeLogsItsFoodOrOffersACustomFood() {
        let app = launch()
        XCTAssertTrue(app.buttons["fixture.reconnect"].waitForExistence(timeout: 10))
        app.buttons["fixture.reconnect"].tap()

        // A known barcode opens its food; adding it logs 100 g.
        app.buttons["nutrition.add.lunch"].tap()
        let scan = app.buttons["nutrition.barcode.scan"]
        XCTAssertTrue(scan.waitForExistence(timeout: 5))
        scan.tap()
        app.buttons["fixture.scan.4006381333931"].tap()
        let add = app.buttons["nutrition.amount.add"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        waitForLabel(app.staticTexts["nutrition.total.kcal"], "380")

        // An unknown one offers a custom food with the barcode shown.
        app.buttons["nutrition.add.dinner"].tap()
        XCTAssertTrue(scan.waitForExistence(timeout: 5))
        scan.tap()
        app.buttons["fixture.scan.96385074"].tap()
        let create = app.buttons["nutrition.barcode.create"]
        XCTAssertTrue(create.waitForExistence(timeout: 10))
        create.tap()
        let barcode = app.staticTexts["nutrition.custom.barcode"]
        XCTAssertTrue(barcode.waitForExistence(timeout: 10))
        XCTAssertTrue(barcode.label.contains("96385074"), barcode.label)
    }

    @MainActor func testScannedProductDefaultsToPortionUsesQuickPickAndRemembersLastLogged() {
        let app = launch()
        XCTAssertTrue(app.buttons["fixture.reconnect"].waitForExistence(timeout: 10))
        app.buttons["fixture.reconnect"].tap()

        // First scan defaults to 1 portion (30 g = 120 kcal).
        app.buttons["nutrition.add.breakfast"].tap()
        let scan = app.buttons["nutrition.barcode.scan"]
        XCTAssertTrue(scan.waitForExistence(timeout: 5))
        scan.tap()
        app.buttons["fixture.scan.4008400404127"].tap()

        let preview = app.staticTexts["nutrition.preview.kcal"]
        XCTAssertTrue(preview.waitForExistence(timeout: 10))
        XCTAssertTrue(preview.label.hasSuffix("120 kcal"), preview.label)
        let amount = app.textFields["nutrition.amount"]
        XCTAssertEqual(amount.value as? String, "1")

        // Switch to package (500 g) and tap ½ -> 250 g = 1,000 kcal.
        let unit = app.buttons["nutrition.unit"]
        XCTAssertTrue(unit.waitForExistence(timeout: 5))
        unit.tap()
        let packageOption = app.buttons["Package (500 g)"]
        XCTAssertTrue(packageOption.waitForExistence(timeout: 5))
        packageOption.tap()

        let half = app.buttons["nutrition.quickPick.0.5"]
        XCTAssertTrue(half.waitForExistence(timeout: 5))
        half.tap()
        let halfKcal = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label ENDSWITH '1,000 kcal'"), object: preview)
        XCTAssertEqual(XCTWaiter.wait(for: [halfKcal], timeout: 10), .completed, preview.label)
        XCTAssertEqual(amount.value as? String, "0.5")

        app.buttons["nutrition.amount.add"].tap()
        let total = app.staticTexts["nutrition.total.kcal"]
        waitForLabel(total, "1,000")

        // Scanning the same product again defaults to the last-logged 0.5 package (1,000 kcal).
        app.buttons["nutrition.add.snack"].tap()
        XCTAssertTrue(scan.waitForExistence(timeout: 5))
        scan.tap()
        app.buttons["fixture.scan.4008400404127"].tap()
        XCTAssertTrue(preview.waitForExistence(timeout: 10))
        XCTAssertTrue(preview.label.hasSuffix("1,000 kcal"), preview.label)
        XCTAssertEqual(amount.value as? String, "0.5")
        app.buttons["nutrition.amount.add"].tap()
        waitForLabel(total, "2,000")
    }

    @MainActor func testShowsTheConsentHintWithoutHealthDataConsent() {
        let app = launch(["-ui-test-nutrition-no-consent"])
        XCTAssertTrue(app.descendants(matching: .any)["nutrition.consent"].waitForExistence(timeout: 10))
    }
}

extension NutritionDiaryUITests {
    @MainActor func testOneThirdServingPreservesPrecisionOnMealEditAndRememberedDefault() {
        let app = launch()
        XCTAssertTrue(app.buttons["fixture.reconnect"].waitForExistence(timeout: 10))
        app.buttons["fixture.reconnect"].tap()

        // Scan granola (500 g package, 400 kcal/100 g) and log 1/3 package -> 166.7 g = 667 kcal (0.33 would be 660).
        app.buttons["nutrition.add.breakfast"].tap()
        let scan = app.buttons["nutrition.barcode.scan"]
        XCTAssertTrue(scan.waitForExistence(timeout: 5))
        scan.tap()
        app.buttons["fixture.scan.4008400404127"].tap()

        let unit = app.buttons["nutrition.unit"]
        XCTAssertTrue(unit.waitForExistence(timeout: 10))
        unit.tap()
        let packageOption = app.buttons["Package (500 g)"]
        XCTAssertTrue(packageOption.waitForExistence(timeout: 5))
        packageOption.tap()

        replace(app.textFields["nutrition.amount"], with: "1/3")
        let preview = app.staticTexts["nutrition.preview.kcal"]
        let thirdKcal = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label ENDSWITH '667 kcal'"), object: preview)
        XCTAssertEqual(XCTWaiter.wait(for: [thirdKcal], timeout: 10), .completed, preview.label)
        // The keyboard's own Add button logs it while the keyboard still covers the form's.
        let keyboardAdd = app.buttons["nutrition.amount.add.keyboard"]
        XCTAssertTrue(keyboardAdd.waitForExistence(timeout: 5))
        keyboardAdd.tap()
        let total = app.staticTexts["nutrition.total.kcal"]
        waitForLabel(total, "667")

        // Reopen the entry and change only the meal: serving count stays 1/3 (667 kcal, not 660).
        app.buttons["nutrition.entry"].firstMatch.tap()
        let mealPicker = app.buttons["nutrition.meal"]
        XCTAssertTrue(mealPicker.waitForExistence(timeout: 5))
        mealPicker.tap()
        let dinnerOption = app.buttons["Dinner"]
        XCTAssertTrue(dinnerOption.waitForExistence(timeout: 5))
        dinnerOption.tap()
        app.buttons["nutrition.entry.save"].tap()
        waitForLabel(total, "667")

        // Scanning granola again remembers 1/3 package (667 kcal, not 660) -> total becomes 1,334 kcal.
        app.buttons["nutrition.add.snack"].tap()
        XCTAssertTrue(scan.waitForExistence(timeout: 5))
        scan.tap()
        app.buttons["fixture.scan.4008400404127"].tap()
        XCTAssertTrue(preview.waitForExistence(timeout: 10))
        XCTAssertTrue(preview.label.hasSuffix("667 kcal"), preview.label)
        app.buttons["nutrition.amount.add"].tap()
        waitForLabel(total, "1,334")
    }
}
