import XCTest

/// Onboarding's one consent screen on the fixture store (`ConsentSetupFixture`): no sign-in, server or HealthKit.
final class ConsentSetupUITests: XCTestCase {
    private static let purposes = ["health_data", "ai_coach", "ai_nutrition"]

    @MainActor private func launch() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-ui-test-consent-setup", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        return app
    }

    @MainActor private func isOn(_ app: XCUIApplication, _ purpose: String) -> Bool {
        app.switches["consent.toggle.\(purpose)"].value as? String == "1"
    }

    @MainActor func testShowsEachPurposeWithItsOwnToggleOff() {
        let app = launch()
        XCTAssertTrue(app.switches["consent.toggle.health_data"].waitForExistence(timeout: 10))
        for purpose in Self.purposes { XCTAssertFalse(isOn(app, purpose)) }
        XCTAssertTrue(app.buttons["Allow all"].exists)
        XCTAssertTrue(app.buttons["Continue with selection"].exists)
    }

    @MainActor func testContinuesWithTheSelectionOnly() {
        let app = launch()
        let coach = app.switches["consent.toggle.ai_coach"]
        XCTAssertTrue(coach.waitForExistence(timeout: 10))
        // The switch sits at the row's trailing edge; the title doesn't toggle it.
        coach.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        app.buttons["consent.setup.continue"].tap()
        XCTAssertTrue(app.staticTexts["consent.setup.done"].waitForExistence(timeout: 5))
        XCTAssertTrue(isOn(app, "ai_coach"))
        XCTAssertFalse(isOn(app, "health_data"))
        XCTAssertFalse(isOn(app, "ai_nutrition"))
    }

    @MainActor func testAllowAllTurnsEveryPurposeOn() {
        let app = launch()
        XCTAssertTrue(app.buttons["consent.setup.allowAll"].waitForExistence(timeout: 10))
        app.buttons["consent.setup.allowAll"].tap()
        XCTAssertTrue(app.staticTexts["consent.setup.done"].waitForExistence(timeout: 5))
        for purpose in Self.purposes { XCTAssertTrue(isOn(app, purpose)) }
    }
}
