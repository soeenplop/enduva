import XCTest

/// AI meal recognition in the diary on the fixture store with a mocked AI (`RecognitionFixtures`): a description is
/// recognised, its question answered and its items reviewed and logged; offline it waits in the queue until reconnect.
@MainActor final class MealRecognitionUITests: XCTestCase {
    private func launch() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-ui-test-nutrition-fixtures", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        return app
    }

    /// Waits for the element's label, or a `LabeledContent`'s value after its title ("Total, 610 kcal").
    private func waitForLabel(
        _ element: XCUIElement, _ label: String, file: StaticString = #filePath, line: UInt = #line
    ) {
        let expectation = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label == %@ OR label ENDSWITH %@", label, ", \(label)"), object: element)
        XCTAssertEqual(
            XCTWaiter.wait(for: [expectation], timeout: 10), .completed, element.label, file: file, line: line)
    }

    /// Swipes up until the element is on screen: the review is a lazy list.
    private func scroll(to element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !(element.exists && element.isHittable) { app.swipeUp() }
        XCTAssertTrue(element.exists && element.isHittable, element.debugDescription)
    }

    /// Opens the recognition sheet and starts one for a description.
    private func describe(_ app: XCUIApplication, _ text: String) {
        let open = app.buttons["recognition.open"]
        XCTAssertTrue(open.waitForExistence(timeout: 10))
        open.tap()
        let field = app.textFields["recognition.text"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText(text)
        app.buttons["recognition.start"].tap()
    }

    func testRecognisesAnswersReviewsAndLogsAMeal() {
        let app = launch()
        XCTAssertTrue(app.buttons["fixture.reconnect"].waitForExistence(timeout: 10))
        app.buttons["fixture.reconnect"].tap()

        describe(app, "Spaghetti with salad")

        // The question, answered with a suggestion; the refinement adds the parmesan.
        let yes = app.buttons["recognition.option"].firstMatch
        XCTAssertTrue(yes.waitForExistence(timeout: 15))
        yes.tap()
        app.buttons["recognition.answers.send"].tap()
        // Spaghetti's best match: 150 kcal/100 g × 350 g; then its second match.
        let spaghetti = app.staticTexts["recognition.item.0.kcal"]
        XCTAssertTrue(spaghetti.waitForExistence(timeout: 15))
        waitForLabel(spaghetti, "525 kcal")
        let wholemeal = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Wholemeal spaghetti'")).firstMatch
        XCTAssertTrue(wholemeal.waitForExistence(timeout: 5))
        wholemeal.tap()
        waitForLabel(spaghetti, "490 kcal")

        // Twice the salad's estimate.
        let salad = app.textFields["recognition.item.1.amount"]
        scroll(to: salad, in: app)
        salad.doubleTap()
        salad.typeText("200")
        waitForLabel(app.staticTexts["recognition.item.1.kcal"], "80 kcal")

        // The refinement added the parmesan: 490 + 80 + 40 kcal.
        scroll(to: app.staticTexts["recognition.item.2.kcal"], in: app)
        waitForLabel(app.staticTexts["recognition.item.2.kcal"], "40 kcal")
        scroll(to: app.staticTexts["recognition.total"], in: app)
        waitForLabel(app.staticTexts["recognition.total"], "610 kcal")
        let confirm = app.buttons["recognition.confirm"]
        scroll(to: confirm, in: app)
        confirm.tap()
        waitForLabel(app.staticTexts["nutrition.total.kcal"], "610")
        XCTAssertFalse(app.descendants(matching: .any)["recognition.queue"].exists)
    }

    /// A recognised dish (#612): its ingredients under it, half eaten as the description said, then all of it.
    func testLogsARecognisedDishWithTheShareEaten() {
        let app = launch()
        XCTAssertTrue(app.buttons["fixture.reconnect"].waitForExistence(timeout: 10))
        app.buttons["fixture.reconnect"].tap()

        describe(app, "Chili with bread")

        XCTAssertTrue(app.staticTexts["recognition.dish.0"].waitForExistence(timeout: 15))
        // The share the description named; then all of it.
        let share = app.textFields["recognition.dish.0.share"]
        XCTAssertTrue(share.waitForExistence(timeout: 5))
        XCTAssertEqual(share.value as? String, "50")
        share.doubleTap()
        share.typeText("100")
        // All of the 700 kcal pot and the 130 kcal bread.
        scroll(to: app.staticTexts["recognition.total"], in: app)
        waitForLabel(app.staticTexts["recognition.total"], "830 kcal")
        let confirm = app.buttons["recognition.confirm"]
        scroll(to: confirm, in: app)
        confirm.tap()
        waitForLabel(app.staticTexts["nutrition.total.kcal"], "830")
    }

    func testQueuesARecognitionOfflineAndSendsItOnReconnect() {
        let app = launch()
        XCTAssertTrue(app.staticTexts["nutrition.total.kcal"].waitForExistence(timeout: 10))

        describe(app, "Spaghetti with salad")
        let message = app.staticTexts["recognition.message"]
        XCTAssertTrue(message.waitForExistence(timeout: 10))
        XCTAssertTrue(message.label.contains("as soon as you're online"), message.label)
        app.buttons["recognition.close"].tap()

        let status = app.staticTexts["recognition.queue.status"]
        XCTAssertTrue(status.waitForExistence(timeout: 10))
        XCTAssertEqual(status.label, "Waiting for a connection")
        app.buttons["fixture.reconnect"].tap()
        waitForLabel(status, "Tap to review")

        // Skipping the question reviews the first estimate: 525 + 40 kcal.
        app.buttons["recognition.queue.row"].firstMatch.tap()
        let skip = app.buttons["recognition.answers.skip"]
        XCTAssertTrue(skip.waitForExistence(timeout: 15))
        skip.tap()
        let total = app.staticTexts["recognition.total"]
        XCTAssertTrue(app.staticTexts["recognition.item.0.kcal"].waitForExistence(timeout: 10))
        scroll(to: total, in: app)
        waitForLabel(total, "565 kcal")
        let confirm = app.buttons["recognition.confirm"]
        scroll(to: confirm, in: app)
        confirm.tap()
        waitForLabel(app.staticTexts["nutrition.total.kcal"], "565")
    }
}
