import XCTest

/// An exercise's records and progress charts on the fixture store's two bench press workouts (`WorkoutFixtures`).
final class ExerciseProgressUITests: XCTestCase {
    @MainActor func testShowsRecordsAndChartsOfALoggedExercise() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-ui-test-workout-fixtures", "-ui-test-workout-history", "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
        ]
        app.launch()

        let exercise = app.buttons["strength.progress.exercise"]
        XCTAssertTrue(exercise.waitForExistence(timeout: 10))
        XCTAssertTrue(exercise.label.contains("Bench Press"), exercise.label)
        exercise.tap()

        let any = app.descendants(matching: .any)
        let heaviest = any["progress.record.max_weight"]
        XCTAssertTrue(heaviest.waitForExistence(timeout: 5))
        XCTAssertTrue(heaviest.label.contains("100 kg"), heaviest.label)
        // Epley on 100 kg × 5; the warm-up's 10 reps don't count.
        XCTAssertTrue(any["progress.record.est_1rm"].label.contains("116.7 kg"))
        XCTAssertTrue(any["progress.record.max_volume_set"].label.contains("640 kg"))
        XCTAssertTrue(any["progress.record.max_reps"].label.contains("8 reps"))

        let oneRepMax = any["progress.oneRepMax"]
        XCTAssertTrue(oneRepMax.exists)
        XCTAssertEqual(oneRepMax.value as? String, "2 workouts, latest 116.7 kg, best 116.7 kg")
        let volume = any["progress.volume"]
        for _ in 0..<3 where !volume.isHittable { app.swipeUp() }
        XCTAssertEqual(volume.value as? String, "2 workouts, latest 500 kg, best 1,090 kg")
    }
}
