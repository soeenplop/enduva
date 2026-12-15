import XCTest

/// The plan calendar on the fixture week (`PlanFixtures`): skipping and unskipping a session and moving one to another
/// day, without sign-in or a server.
final class PlanCalendarUITests: XCTestCase {
    private static let calendar = Calendar(identifier: .iso8601)

    private static func day(_ date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    @MainActor func testSkipsUnskipsAndMovesSessions() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-ui-test-plan-fixtures", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()

        let monday = try XCTUnwrap(Self.calendar.dateInterval(of: .weekOfYear, for: .now)?.start)
        let any = app.descendants(matching: .any)
        let mondayCard = any["plan.day.\(Self.day(monday))"]
        XCTAssertTrue(mondayCard.waitForExistence(timeout: 10))
        XCTAssertTrue(mondayCard.descendants(matching: .any)["plan.session"].label.contains("Run"))

        // Skip the strength session on Wednesday, then plan it again.
        let wednesday = try XCTUnwrap(Self.calendar.date(byAdding: .day, value: 2, to: monday))
        let wednesdayCard = any["plan.day.\(Self.day(wednesday))"]
        scrollTo(wednesdayCard.buttons["plan.skip"], in: app)
        wednesdayCard.buttons["plan.skip"].tap()
        XCTAssertTrue(wednesdayCard.buttons["plan.unskip"].waitForExistence(timeout: 5))
        XCTAssertTrue(wednesdayCard.descendants(matching: .any)["plan.session"].label.contains("Skipped"))
        wednesdayCard.buttons["plan.unskip"].tap()
        XCTAssertTrue(wednesdayCard.buttons["plan.skip"].waitForExistence(timeout: 5))

        // Move Monday's run to Tuesday (or, at a month's end, to the Sunday before, so the picker shows the day).
        let tuesday = try XCTUnwrap(Self.calendar.date(byAdding: .day, value: 1, to: monday))
        let sameMonth = Self.calendar.isDate(tuesday, equalTo: monday, toGranularity: .month)
        let target = try XCTUnwrap(sameMonth ? tuesday : Self.calendar.date(byAdding: .day, value: -1, to: monday))
        scrollTo(mondayCard.buttons["plan.move"], in: app, up: true)
        mondayCard.buttons["plan.move"].tap()
        let confirm = app.buttons["plan.move.confirm"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        XCTAssertFalse(confirm.isEnabled)
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US")
        formatter.dateFormat = "EEEE, MMMM d"
        // The graphical picker labels the current day "Today, Tuesday, December 15", so the target matches with or
        // without that prefix; the day mustn't run on into another one ("December 1" vs "December 15").
        let label = NSRegularExpression.escapedPattern(for: formatter.string(from: target))
        let dayButton = app.datePickers.buttons.matching(
            NSPredicate(format: "label MATCHES %@", "^(Today, )?\(label)(\\D.*)?$")
        ).firstMatch
        XCTAssertTrue(dayButton.waitForExistence(timeout: 5))
        dayButton.tap()
        XCTAssertTrue(confirm.isEnabled)
        confirm.tap()

        XCTAssertTrue(mondayCard.staticTexts["Nothing planned"].waitForExistence(timeout: 5))
        if sameMonth {
            let moved = any["plan.day.\(Self.day(target))"].descendants(matching: .any)["plan.session"]
            XCTAssertTrue(moved.waitForExistence(timeout: 5))
            XCTAssertTrue(moved.label.contains("Moved from"))
        }
    }

    @MainActor private func scrollTo(_ element: XCUIElement, in app: XCUIApplication, up: Bool = false) {
        for _ in 0..<6 where !(element.exists && element.isHittable) {
            if up { app.swipeDown() } else { app.swipeUp() }
        }
    }
}
