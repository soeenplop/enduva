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
    @Test func simulatedRestOverridesPlanWithoutMutatingIt() {
        let last = day("2026-12-30", load: 80)
        let first = day("2026-12-31", load: 0).date
        let second = day("2027-01-01", load: 0).date
        let plan = [first: 86.0]
        let changes = TrainingLoadShaping.forecast(
            after: last, calendar: calendar, plannedLoads: plan, overrides: [first: 0, second: 10])
        #expect(changes[0].load == 0)
        #expect(changes[1].load == 10)
        #expect(changes[1].tsb == changes[0].ctl - changes[0].atl)
        #expect(TrainingLoadShaping.forecast(after: last, calendar: calendar, plannedLoads: plan)[0].load == 86)
    }

    @Test func forecastKeepsCalendarDaysAndUsesPriorForm() {
        var local = calendar
        local.timeZone = TimeZone(identifier: "Europe/Berlin")!
        let last = TrainingLoadDay(
            date: TrainingLoadShaping.day("2026-03-28", calendar: local)!, load: 90, ctl: 43, atl: 80, tsb: 3)
        let future = TrainingLoadShaping.forecast(after: last, calendar: local)
        let planned = TrainingLoadShaping.forecast(after: last, calendar: local, plannedLoads: [future[0].date: 86])
        #expect(planned[0].ctl == 45)
        #expect(planned[0].atl == 81.5)
        #expect(planned[0].tsb == -37)
        #expect(planned[1].tsb == -36.5)
        #expect(future.count == 14)
        #expect(future[0].ctl == 41)
        #expect(future[0].atl == 60)
        #expect(future[0].tsb == -37)
        #expect(future[1].tsb == -19)
        #expect(future.allSatisfy { $0.load == 0 })
        #expect(TrainingLoadShaping.apiDay(future[13].date, calendar: local) == "2026-04-11")
    }

    @Test func selectionUsesContainingPeriodAndLeavesGapsEmpty() {
        let days = [day("2026-11-23", load: 1), day("2026-11-30", load: 2)]
        let weeks = TrainingLoadShaping.weekly(days, calendar: calendar)
        let late = days[0].date.addingTimeInterval(23 * 3600)
        let sunday = late.addingTimeInterval(6 * 86400)
        #expect(
            TrainingLoadShaping.selected(weeks, at: sunday, unit: .weekOfYear, calendar: calendar, date: \.start)?.load
                == 1)
        #expect(
            TrainingLoadShaping.selected(weeks, at: days[1].date, unit: .weekOfYear, calendar: calendar, date: \.start)?
                .load == 2)
        #expect(TrainingLoadShaping.selected(days, at: sunday, unit: .day, calendar: calendar, date: \.date) == nil)
        #expect(TrainingLoadShaping.selected(days, at: late, unit: .day, calendar: calendar, date: \.date)?.load == 1)
    }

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
        #expect(dates(.sevenDays) == ["2026-12-03"])
        #expect(dates(.thirtyDays) == ["2026-12-03"])
        #expect(dates(.ninetyDays) == ["2026-10-22", "2026-10-23", "2026-12-03"])
        #expect(dates(.sixWeeks) == ["2026-10-23", "2026-12-03"])
        #expect(dates(.threeMonths) == ["2026-09-03", "2026-10-22", "2026-10-23", "2026-12-03"])
        #expect(dates(.oneYear).first == "2025-12-03")
        #expect(dates(.oneYear).count == 6)
    }

    @Test func labelsEachMethodsThresholdSource() {
        let methods = TrainingLoadShaping.methods(
            values: ["lthr": 168, "thresholdSpeedMps": 3.9], estimated: ["lthr"], scale: .tss)
        #expect(methods.map(\.source) == [.estimated, .user, .missing, .notNeeded])
        #expect(methods.map(\.method) == [.hrtss, .rtss, .stss, .srpe])

        let trimpMethods = TrainingLoadShaping.methods(
            values: ["hrMax": 192, "hrRest": 48, "thresholdSpeedMps": 4.0], estimated: [], scale: .trimp)
        #expect(trimpMethods.map(\.method) == [.trimp, .rtss, .stss, .srpe])
        #expect(trimpMethods.map(\.source) == [.user, .user, .missing, .notNeeded])

        // Without resting HR, TRIMP^exp falls back to 60 bpm as an estimate.
        let trimpDefaultRest = TrainingLoadShaping.methods(
            values: ["hrMax": 192], estimated: [], scale: .trimp)
        #expect(trimpDefaultRest.first?.source == .estimated)
    }

    @Test func formatsAndValidatesThresholdsAndCustomHeartRateZones() {
        #expect(ThresholdsFormat.speedToClock(mps: 4, unitM: 1000) == "4:10")
        #expect(ThresholdsFormat.clockToSpeed("04:10", unitM: 1000) == 4)
        #expect(ThresholdsFormat.speedToClock(mps: 1.25, unitM: 100) == "1:20")
        #expect(ThresholdsFormat.clockToSpeed("1:20", unitM: 100) == 1.25)
        #expect(ThresholdsFormat.clockToSpeed("04:60", unitM: 1000) == nil)
        #expect(ThresholdsFormat.formatValue(key: "hrMax", value: 191.6) == "192 bpm")
        #expect(ThresholdsFormat.formatValue(key: "thresholdSpeedMps", value: 4) == "4:10 /km")
        #expect(ThresholdsFormat.formatValue(key: "cssMps", value: 1.25) == "1:20 /100 m")

        #expect(ThresholdsFormat.derivedZoneBoundaries(hrMax: 200, hrRest: 50) == [140, 155, 170, 185])
        #expect(ThresholdsFormat.derivedZoneBoundaries(hrMax: 200, hrRest: nil) == [120, 140, 160, 180])

        let valid = ThresholdOverrideDraft(
            validFrom: "2026-12-16", hrMax: "192", hrRest: "48", lthr: "169",
            thresholdPace: "04:10", cssPace: "01:40", zones: ["130", "148", "163", "178"])
        let parsed = ThresholdsFormat.parseDraft(valid)
        #expect(parsed?.validFrom == "2026-12-16")
        #expect(parsed?.update.hrMax == 192)
        #expect(parsed?.update.thresholdSpeedMps == 4)
        #expect(parsed?.update.cssMps == 1)
        #expect(parsed?.update.hrZoneBoundaries == [130, 148, 163, 178])

        // Incomplete or non-ascending zone boundaries or empty drafts are rejected.
        #expect(
            ThresholdsFormat.parseDraft(
                ThresholdOverrideDraft(validFrom: "2026-12-16", hrMax: "190", zones: ["130", "148", "163", ""])
            ) == nil)
        #expect(
            ThresholdsFormat.parseDraft(
                ThresholdOverrideDraft(validFrom: "2026-12-16", zones: ["130", "148", "148", "178"])
            ) == nil)
        #expect(ThresholdsFormat.parseDraft(ThresholdOverrideDraft(validFrom: "2026-12-16")) == nil)
    }

    @Test func mapsLoadScaleWithForwardCompatibleDefault() {
        #expect(TrainingLoadScale(apiValue: "trimp") == .trimp)
        #expect(TrainingLoadScale(apiValue: "tss") == .tss)
        #expect(TrainingLoadScale(apiValue: "unknown_future_model") == .trimp)
        #expect(TrainingLoadScale.trimp.unitName == "TRIMP")
        #expect(TrainingLoadScale.tss.unitName == "TSS")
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
