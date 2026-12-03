import Foundation
import Testing

@testable import EnduvaKit

private let calendar: Calendar = {
    var calendar = Calendar(identifier: .iso8601)
    calendar.timeZone = .gmt
    return calendar
}()

private func day(_ string: String, load: Double) -> TrainingLoadDay {
    TrainingLoadDay(
        date: TrainingLoadShaping.day(string, calendar: calendar)!, load: load, ctl: 1, atl: 1, tsb: 0)
}

@Suite struct TrainingLoadTests {
    @Test func sumsTheLoadPerCalendarWeek() {
        // Mon 23 Nov to Sun 6 Dec 2026: two ISO weeks.
        let days = [
            day("2026-11-23", load: 50), day("2026-11-29", load: 30), day("2026-11-30", load: 100),
            day("2026-12-06", load: 20),
        ]
        let weeks = TrainingLoadShaping.weekly(days.reversed(), calendar: calendar)
        #expect(weeks.map(\.load) == [80, 120])
        #expect(weeks.map { TrainingLoadShaping.apiDay($0.start, calendar: calendar) } == ["2026-11-23", "2026-11-30"])
        #expect(TrainingLoadShaping.weekly([], calendar: calendar).isEmpty)
    }

    @Test func filtersTheDaysOfARangeEndingToday() {
        let today = TrainingLoadShaping.day("2026-12-03", calendar: calendar)!.addingTimeInterval(15 * 3600)
        let days = ["2025-12-02", "2025-12-03", "2026-09-02", "2026-09-03", "2026-10-22", "2026-10-23", "2026-12-03"]
            .map { day($0, load: 1) }
        let dates = { (range: TrainingLoadRange) in
            range.filter(days, endingOn: today, calendar: calendar).map {
                TrainingLoadShaping.apiDay($0.date, calendar: calendar)
            }
        }
        #expect(dates(.sixWeeks) == ["2026-10-23", "2026-12-03"])
        #expect(dates(.threeMonths) == ["2026-09-03", "2026-10-22", "2026-10-23", "2026-12-03"])
        #expect(dates(.oneYear).first == "2025-12-03")
        #expect(dates(.oneYear).count == 6)
    }

    @Test func labelsEachMethodsThresholdSource() {
        let methods = TrainingLoadShaping.methods(
            values: ["lthr": 168, "thresholdSpeedMps": 3.9], estimated: ["lthr"])
        #expect(methods.map(\.source) == [.estimated, .user, .missing, .notNeeded])
        #expect(methods.map(\.method) == [.hrtss, .rtss, .stss, .srpe])
    }

    @Test func parsesAndFormatsAPIDays() {
        #expect(TrainingLoadShaping.day("2026-02-30x", calendar: calendar) == nil)
        let date = TrainingLoadShaping.day("2026-03-07", calendar: calendar)!
        #expect(TrainingLoadShaping.apiDay(date, calendar: calendar) == "2026-03-07")
    }

    @Test func isEmptyBeforeTheFirstSession() {
        let zero = TrainingLoadDay(date: .now, load: 0, ctl: 0, atl: 0, tsb: 0)
        #expect(TrainingLoadSnapshot(days: [], pending: false, methods: []).isEmpty)
        #expect(TrainingLoadSnapshot(days: [zero], pending: false, methods: []).isEmpty)
        #expect(!TrainingLoadSnapshot(days: [zero, day("2026-12-01", load: 10)], pending: false, methods: []).isEmpty)
    }
}
