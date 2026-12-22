import XCTest

/// The training-load card and chart on the app's synthetic fixture series (`TrainingLoadFixtures`): no sign-in,
/// server or health data.
final class TrainingLoadUITests: XCTestCase {
    @MainActor func testOpensTheChartWithWeeklyLoadAndMethodLabels() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-ui-test-activity-fixtures", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()

        let card = app.buttons["trainingLoad.card"]
        XCTAssertTrue(card.waitForExistence(timeout: 10))
        XCTAssertTrue(card.label.contains("Fitness (CTL)"))
        card.tap()

        let any = app.descendants(matching: .any)
        let chart = any["trainingLoad.chart"]
        XCTAssertTrue(chart.waitForExistence(timeout: 5))
        XCTAssertTrue((chart.value as? String ?? "").contains("TRIMP"))
        XCTAssertTrue(any["trainingLoad.weekly"].exists)
        any["trainingLoad.range"].tap()
        XCTAssertTrue(app.buttons["7 days"].waitForExistence(timeout: 5))
        app.buttons["1 year"].tap()
        XCTAssertTrue(chart.exists)

        let trimp = any["trainingLoad.method.trimp"]
        for _ in 0..<5 where !trimp.exists { app.swipeUp() }
        XCTAssertTrue(trimp.label.contains("TRIMP^exp"))
        XCTAssertTrue(trimp.label.contains("Estimated"))
        XCTAssertTrue(any["trainingLoad.method.rtss"].label.contains("Set by you"))
        XCTAssertTrue(any["trainingLoad.method.stss"].label.contains("No threshold"))
    }
}
