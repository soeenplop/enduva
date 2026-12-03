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
        XCTAssertTrue((chart.value as? String ?? "").contains("TSS points"))
        XCTAssertTrue(any["trainingLoad.weekly"].exists)
        app.buttons["1 year"].tap()
        XCTAssertTrue(chart.exists)

        let hrtss = any["trainingLoad.method.hrtss"]
        for _ in 0..<5 where !hrtss.exists { app.swipeUp() }
        XCTAssertTrue(hrtss.label.contains("hrTSS"))
        XCTAssertTrue(hrtss.label.contains("Estimated"))
        XCTAssertTrue(any["trainingLoad.method.rtss"].label.contains("Set by you"))
        XCTAssertTrue(any["trainingLoad.method.stss"].label.contains("No threshold"))
    }
}
