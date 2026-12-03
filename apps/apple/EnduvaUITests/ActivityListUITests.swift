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
        XCTAssertTrue(app.staticTexts["4:38 /km"].exists)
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
}
