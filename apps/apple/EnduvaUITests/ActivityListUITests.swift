import XCTest

/// The activity list on the app's synthetic fixture activities (`ActivityFixtures`): no sign-in, server or health data.
final class ActivityListUITests: XCTestCase {
    @MainActor private func launch() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-ui-test-activity-fixtures", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        return app
    }

    @MainActor func testListsTheActivitiesNewestFirstAndFiltersBySport() {
        let app = launch()
        let rows = app.buttons.matching(identifier: "activity.row")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(rows.count, 3)
        XCTAssertTrue(rows.element(boundBy: 0).label.contains("Tempo run by the lake"))
        XCTAssertTrue(rows.element(boundBy: 0).label.contains("14.2 km"))
        XCTAssertTrue(rows.element(boundBy: 2).label.contains("2,200 m"))

        app.buttons["activities.sport.ride"].tap()
        XCTAssertEqual(rows.count, 1)
        XCTAssertTrue(rows.element(boundBy: 0).label.contains("Fjord loop endurance ride"))

        app.buttons["activities.sport.hike"].tap()
        XCTAssertEqual(rows.count, 0)
        XCTAssertTrue(app.staticTexts["No activities for this sport"].exists)

        app.buttons["activities.sport.all"].tap()
        XCTAssertEqual(rows.count, 3)
    }

    @MainActor func testOpensAnActivityAndGoesBack() {
        let app = launch()
        let rows = app.buttons.matching(identifier: "activity.row")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10))
        rows.element(boundBy: 0).tap()

        let title = app.staticTexts["activity.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        XCTAssertEqual(title.label, "Tempo run by the lake")
        XCTAssertTrue(app.staticTexts["4:38 min/km"].exists)
        XCTAssertTrue(app.staticTexts["+145 m"].exists)

        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 5))
    }

    @MainActor func testShowsTheRouteMapChartsAndSplits() {
        let app = launch()
        let rows = app.buttons.matching(identifier: "activity.row")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10))
        rows.element(boundBy: 0).tap()

        let any = app.descendants(matching: .any)
        XCTAssertTrue(any["activity.map"].waitForExistence(timeout: 5))
        XCTAssertTrue(any["activity.chart.pace"].exists)
        let split = any.matching(identifier: "activity.split").firstMatch
        for _ in 0..<5 where !split.exists { app.swipeUp() }
        XCTAssertTrue(split.exists)
        XCTAssertTrue(split.label.contains("1.0 km"))
    }

    @MainActor func testShowsNoMapForAnActivityWithoutAStream() {
        let app = launch()
        let rows = app.buttons.matching(identifier: "activity.row")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10))
        rows.element(boundBy: 1).tap()

        XCTAssertTrue(app.staticTexts["activity.title"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any)["activity.map"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["activity.chart.speed"].exists)
    }

    @MainActor func testEditsAnActivitysTitle() {
        let app = launch()
        let rows = app.buttons.matching(identifier: "activity.row")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10))
        rows.element(boundBy: 1).tap()

        app.buttons["activity.edit"].tap()
        let field = app.textFields["activity.edit.title"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.clearAndType("Hill repeats")
        app.buttons["activity.edit.save"].tap()

        let title = app.staticTexts["activity.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        XCTAssertFalse(field.exists)
        XCTAssertEqual(title.label, "Hill repeats")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(rows.element(boundBy: 1).label.contains("Hill repeats"))
    }

    @MainActor func testDeletesAnActivityAfterConfirming() {
        let app = launch()
        let rows = app.buttons.matching(identifier: "activity.row")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10))
        rows.element(boundBy: 1).tap()

        let delete = app.buttons["activity.delete"]
        for _ in 0..<5 where !delete.isHittable { app.swipeUp() }
        delete.tap()
        // The dialog's button nests an element with the same identifier.
        let confirm = app.buttons["activity.delete.confirm"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.tap()

        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 5))
        XCTAssertEqual(rows.count, 2)
        for index in 0..<rows.count {
            XCTAssertFalse(rows.element(boundBy: index).label.contains("Fjord loop endurance ride"))
        }
    }
}

extension XCUIElement {
    /// Replaces the field's text with `text`: taps its end, deletes what is there and types.
    fileprivate func clearAndType(_ text: String) {
        coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        let current = value as? String ?? ""
        typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count) + text)
    }
}
