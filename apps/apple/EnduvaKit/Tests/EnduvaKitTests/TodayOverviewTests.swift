import Foundation
import Testing

@testable import EnduvaKit

// The Today tab's figures (#674).

private let calendar: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    return calendar
}()

private func loadDay(_ day: String, load: Double, ctl: Double = 40, atl: Double = 40, tsb: Double = 0)
    -> TrainingLoadDay
{
    TrainingLoadDay(date: TrainingLoadShaping.day(day, calendar: calendar)!, load: load, ctl: ctl, atl: atl, tsb: tsb)
}

private func session(
    _ day: String, _ kind: PlannedSessionItem.Kind, order: Int = 0, status: PlannedSessionItem.Status = .planned
) -> PlannedSessionItem {
    PlannedSessionItem(id: UUID(), day: day, sortOrder: order, kind: kind, status: status)
}

@Suite struct TodayOverviewTests {
    @Test func readsTheFormStateOnBothScales() {
        #expect(TodayOverview.FormState(tsb: 10) == .fresh)
        #expect(TodayOverview.FormState(tsb: 5) == .balanced)
        #expect(TodayOverview.FormState(tsb: -10) == .balanced)
        #expect(TodayOverview.FormState(tsb: -11) == .fatigued)

        let trimpBands = TrainingLoadScale.trimp.defaultBands
        #expect(TodayOverview.FormState(tsb: 8, bands: trimpBands) == .balanced)
        #expect(TodayOverview.FormState(tsb: 9, bands: trimpBands) == .fresh)
        #expect(TodayOverview.FormState(tsb: -15, bands: trimpBands) == .balanced)
        #expect(TodayOverview.FormState(tsb: -18, bands: trimpBands) == .fatigued)
    }

    @Test func takesTodaysFormAndTheFitnessChangeOfTheWeek() throws {
        let days = [
            loadDay("2026-12-13", load: 0, ctl: 45),
            loadDay("2026-12-14", load: 80, ctl: 47),
            loadDay("2026-12-15", load: 0, ctl: 46.5, tsb: -12),
            loadDay("2026-12-16", load: 0, ctl: 46),
        ]
        let trimpSnapshot = TrainingLoadSnapshot(days: days, pending: false, methods: [])
        let trimpForm = try #require(
            TodayOverview.form(trimpSnapshot, monday: "2026-12-14", today: "2026-12-15", calendar: calendar))
        #expect(trimpForm.tsb == -12)
        #expect(trimpForm.ctl == 46.5)
        #expect(trimpForm.ctlChange == 1.5)
        #expect(trimpForm.scale == .trimp)
        #expect(trimpForm.state == .balanced)

        let tssSnapshot = TrainingLoadSnapshot(days: days, pending: false, methods: [], scale: .tss)
        let tssForm = try #require(
            TodayOverview.form(tssSnapshot, monday: "2026-12-14", today: "2026-12-15", calendar: calendar))
        #expect(tssForm.scale == .tss)
        #expect(tssForm.state == .fatigued)
    }

    @Test func hasNoFormWithoutTrainingLoad() {
        let empty = TrainingLoadSnapshot(
            days: [loadDay("2026-12-14", load: 0, ctl: 0, atl: 0)], pending: false, methods: [])
        #expect(TodayOverview.form(empty, monday: "2026-12-14", today: "2026-12-15", calendar: calendar) == nil)
        let first = TrainingLoadSnapshot(days: [loadDay("2026-12-15", load: 50, ctl: 2)], pending: false, methods: [])
        let form = TodayOverview.form(first, monday: "2026-12-14", today: "2026-12-15", calendar: calendar)
        #expect(form?.ctlChange == nil)
    }

    @Test func marksTheTrainingDaysOfTheWeek() {
        let snapshot = TrainingLoadSnapshot(
            days: [loadDay("2026-12-13", load: 60), loadDay("2026-12-14", load: 80), loadDay("2026-12-15", load: 0)],
            pending: false, methods: [])
        let days = TodayOverview.momentum(snapshot, monday: "2026-12-14", today: "2026-12-15", calendar: calendar)
        #expect(days.count == 7)
        #expect(days.map(\.trained) == [true, false, false, false, false, false, false])
        #expect(days.first(where: \.isToday)?.day == "2026-12-15")
        #expect(days.first(where: \.isFuture)?.day == "2026-12-16")
    }

    @Test func countsThePlannedTrainingSessionsOfTheWeek() {
        let week = PlanWeek(
            hasPlan: true,
            sessions: [
                session("2026-12-14", .endurance(.run), status: .done),
                session("2026-12-15", .strength),
                session("2026-12-16", .rest),
                session("2026-12-17", .endurance(.ride), status: .skipped),
            ])
        #expect(TodayOverview.goal(week) == TodayOverview.Goal(done: 1, planned: 3))
        #expect(TodayOverview.goal(PlanWeek(hasPlan: false, sessions: [])) == nil)
    }

    @Test func reloadsTheTrainingLoadOnlyWhenStale() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        #expect(TodayOverview.needsReload(loadedAt: nil, now: now))
        #expect(!TodayOverview.needsReload(loadedAt: now.addingTimeInterval(-60), now: now))
        #expect(!TodayOverview.needsReload(loadedAt: now.addingTimeInterval(-14 * 60), now: now))
        #expect(TodayOverview.needsReload(loadedAt: now.addingTimeInterval(-15 * 60), now: now))
        #expect(TodayOverview.needsReload(loadedAt: now.addingTimeInterval(60), now: now))
        #expect(!TodayOverview.needsReload(loadedAt: now.addingTimeInterval(-90), now: now, maxAge: 120))
    }

    @Test func splitsTodaysSessionsByKind() {
        let week = PlanWeek(
            hasPlan: true,
            sessions: [
                session("2026-12-15", .endurance(.run), order: 2),
                session("2026-12-15", .endurance(nil), order: 1),
                session("2026-12-15", .strength),
                session("2026-12-15", .rest),
                session("2026-12-16", .endurance(.run)),
            ])
        let today = TodayOverview.sessions(week, today: "2026-12-15")
        #expect(today.endurance.map(\.sortOrder) == [1, 2])
        #expect(today.strength.count == 1)
    }
}
