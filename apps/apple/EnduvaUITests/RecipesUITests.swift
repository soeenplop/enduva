import XCTest

/// Recipes and dishes on the fixture store (`NutritionFixtures`, task 3.9): a recipe is created from the catalog,
/// cooked, half of it logged to lunch, and the rest logged from the leftovers to dinner.
final class RecipesUITests: XCTestCase {
    private func launch() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-ui-test-nutrition-fixtures", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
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

    /// Waits for a label that ends with `suffix`: a value in a labelled row reads "Left, 50%".
    private func waitForSuffix(
        _ element: XCUIElement, _ suffix: String, file: StaticString = #filePath, line: UInt = #line
    ) {
        let expectation = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label ENDSWITH %@", suffix), object: element)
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

    /// Taps an element of a form, scrolling it into view first.
    private func tap(_ element: XCUIElement, in app: XCUIApplication) {
        XCTAssertTrue(element.waitForExistence(timeout: 5))
        var swipes = 0
        while !element.isHittable && swipes < 5 {
            app.swipeUp()
            swipes += 1
        }
        element.tap()
    }

    @MainActor func testCooksARecipeLogsHalfAndTheRestFromTheLeftovers() {
        let app = launch()
        let total = app.staticTexts["nutrition.total.kcal"]
        XCTAssertTrue(total.waitForExistence(timeout: 10))
        app.buttons["fixture.reconnect"].tap()

        // A recipe of 80 g oats (372 kcal / 100 g) for two servings.
        app.buttons["nutrition.add.lunch"].tap()
        tap(app.buttons["recipe.new"], in: app)
        let name = app.textFields["recipe.name"]
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        name.tap()
        name.typeText("Porridge")
        replace(app.textFields["recipe.servings"], with: "2")
        app.buttons["recipe.ingredient.add"].tap()
        let search = app.searchFields["Search ingredients"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("oats")
        let food = app.buttons["recipe.ingredient.food"].firstMatch
        XCTAssertTrue(food.waitForExistence(timeout: 10))
        food.tap()
        replace(app.textFields["recipe.ingredient.newAmount"], with: "80")
        app.buttons["recipe.ingredient.confirm"].tap()
        waitForSuffix(app.staticTexts["recipe.total.kcal"], "298 kcal")
        app.buttons["recipe.save"].tap()

        // Cook it and log half to lunch.
        let recipe = app.buttons["recipe.row"].firstMatch
        XCTAssertTrue(recipe.waitForExistence(timeout: 5))
        recipe.tap()
        tap(app.buttons["recipe.cook"], in: app)
        waitForSuffix(app.staticTexts["dish.remaining"], "100%")
        app.buttons["dish.quick.50"].tap()
        tap(app.buttons["dish.log"], in: app)
        waitForLabel(total, "149")

        // The other half is a leftover: log the rest to dinner.
        app.buttons["nutrition.add.dinner"].tap()
        let leftover = app.buttons["dish.leftover"].firstMatch
        XCTAssertTrue(leftover.waitForExistence(timeout: 5))
        leftover.tap()
        waitForSuffix(app.staticTexts["dish.remaining"], "50%")
        tap(app.buttons["dish.logRest"], in: app)
        waitForLabel(total, "298")

        // Eaten up: no leftovers any more, and everything synced.
        app.buttons["nutrition.add.snack"].tap()
        XCTAssertTrue(app.buttons["recipe.row"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["dish.leftover"].exists)
        app.buttons["Cancel"].firstMatch.tap()
        waitForLabel(app.staticTexts["fixture.pending"], "pending 0")
    }
}
