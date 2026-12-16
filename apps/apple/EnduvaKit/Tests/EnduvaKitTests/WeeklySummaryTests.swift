import Testing

@testable import EnduvaKit

@Suite struct WeeklySummaryTests {
    @Test func keepsKnownHighlightsInOrder() {
        #expect(
            WeeklySummaryHighlight.known(["kcal_on_target", "something_new", "plan_complete"])
                == [.kcalOnTarget, .planComplete])
    }

    @Test func stepsToNeighbouringWeeks() {
        #expect(APIWeeklySummarySource.neighbourWeek("2026-12-28", weeks: 1) == "2027-01-04")
        #expect(APIWeeklySummarySource.neighbourWeek("2026-11-02", weeks: -1) == "2026-10-26")
        #expect(APIWeeklySummarySource.neighbourWeek("not-a-day", weeks: 1) == nil)
    }

    @Test func stopsAtTheRunningWeek() {
        #expect(APIWeeklySummarySource.nextWeek("2026-11-30", complete: true) == "2026-12-07")
        #expect(APIWeeklySummarySource.nextWeek("2026-12-14", complete: false) == nil)
    }
}
