import XCTest

/// Logging a strength workout on the fixture store (`WorkoutFixtures`): offline, then reconnecting syncs it.
final class WorkoutLoggingUITests: XCTestCase {
    @MainActor func testLogsAWorkoutOfflineAndSyncsOnReconnect() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-ui-test-workout-fixtures", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()

        let start = app.buttons["strength.startEmpty"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        start.tap()

        let addExercise = app.buttons["workout.addExercise"]
        XCTAssertTrue(addExercise.waitForExistence(timeout: 5))
        addExercise.tap()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("Bench")
        let bench = app.buttons["exercisePicker.row"].firstMatch
        XCTAssertTrue(bench.waitForExistence(timeout: 5))
        bench.tap()

        let weight = app.textFields["workout.set.weight"].firstMatch
        XCTAssertTrue(weight.waitForExistence(timeout: 5))
        weight.tap()
        weight.typeText("80")
        let reps = app.textFields["workout.set.reps"].firstMatch
        reps.tap()
        reps.typeText("8")
        app.buttons["workout.set.done"].firstMatch.tap()

        // Checking a set off starts the rest timer.
        XCTAssertTrue(app.buttons["rest.skip"].waitForExistence(timeout: 5))
        app.buttons["rest.skip"].tap()

        app.buttons["workout.finish"].tap()
        let volume = app.descendants(matching: .any)["summary.volume"]
        XCTAssertTrue(volume.waitForExistence(timeout: 5))
        XCTAssertTrue(volume.label.contains("640"), volume.label)
        app.buttons["summary.done"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["strength.history.row"].waitForExistence(timeout: 5))

        // Offline: the workout waits in the outbox; reconnecting sends it.
        let pending = app.staticTexts["fixture.pending"]
        // A positive count: not 0 (synced) and not -1 (the fixture couldn't read the outbox).
        let queued = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label MATCHES 'pending [1-9][0-9]*'"), object: pending)
        XCTAssertEqual(XCTWaiter.wait(for: [queued], timeout: 10), .completed, pending.label)
        app.buttons["fixture.reconnect"].tap()
        let synced = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == 'pending 0'"), object: pending)
        XCTAssertEqual(XCTWaiter.wait(for: [synced], timeout: 10), .completed, pending.label)
    }
}
