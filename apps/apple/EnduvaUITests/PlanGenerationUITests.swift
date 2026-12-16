import XCTest

/// "Create plan" on the fixture plan (`PlanFixtures`), without sign-in or a server (#695): a generated plan is a draft
/// that the sheet can be closed on, is offered again on the next visit to discard or continue with, and shows in the
/// calendar once kept.
final class PlanGenerationUITests: XCTestCase {
    private static let calendar = Calendar(identifier: .iso8601)

    private static func day(_ date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    @MainActor func testKeepsADraftOnlyWhenAccepted() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-ui-test-plan-fixtures", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()

        // The default start: today on a Monday, otherwise the next Monday.
        let today = Self.calendar.startOfDay(for: .now)
        let monday = try XCTUnwrap(Self.calendar.dateInterval(of: .weekOfYear, for: today)?.start)
        let start = monday == today ? today : try XCTUnwrap(Self.calendar.date(byAdding: .day, value: 7, to: monday))

        let create = app.buttons["plan.create"]
        XCTAssertTrue(create.waitForExistence(timeout: 10))
        create.tap()
        generate(in: app)

        // Closing the sheet keeps the draft out of the calendar; the next visit offers it.
        app.buttons["plan.create.cancel"].tap()
        XCTAssertTrue(create.waitForExistence(timeout: 5))
        create.tap()
        XCTAssertTrue(app.descendants(matching: .any)["plan.create.resume"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["A plan you haven’t kept yet"].exists)

        // Discarding it goes back to the choices; a new draft is kept from the preview.
        app.buttons["plan.create.resume.discard"].tap()
        generate(in: app)
        app.buttons["plan.create.cancel"].tap()
        create.tap()
        let resume = app.buttons["plan.create.resume.continue"]
        XCTAssertTrue(resume.waitForExistence(timeout: 5))
        resume.tap()
        let keep = app.buttons["plan.create.keep"]
        scrollTo(keep, in: app)
        keep.tap()

        // The calendar opens on the plan's first week with its run.
        let startCard = app.descendants(matching: .any)["plan.day.\(Self.day(start))"]
        XCTAssertTrue(startCard.waitForExistence(timeout: 10))
        XCTAssertTrue(startCard.descendants(matching: .any)["plan.session"].label.contains("Draft run"))
    }

    /// Generates a plan from the default choices and waits for its preview.
    @MainActor private func generate(in app: XCUIApplication) {
        let generate = app.buttons["plan.create.generate"]
        XCTAssertTrue(generate.waitForExistence(timeout: 5))
        scrollTo(generate, in: app)
        generate.tap()
        let name = app.staticTexts["plan.create.name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        XCTAssertEqual(name.label, "Fixture Base")
    }

    @MainActor private func scrollTo(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !(element.exists && element.isHittable) {
            app.swipeUp()
        }
    }
}
