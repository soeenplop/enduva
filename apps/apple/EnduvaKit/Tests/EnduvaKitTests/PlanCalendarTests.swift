import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

@Suite struct PlanDaysTests {
    @Test func validatesAndAddsDays() {
        #expect(PlanDays.date("2026-12-07") != nil)
        #expect(PlanDays.date("2026-02-29") == nil)
        #expect(PlanDays.date("not-a-day") == nil)
        #expect(PlanDays.add(1, to: "2026-12-31") == "2027-01-01")
        #expect(PlanDays.add(-1, to: "2026-03-01") == "2026-02-28")
        #expect(PlanDays.add(2, to: "2026-03-28") == "2026-03-30")
    }

    @Test func findsTheIsoWeek() {
        #expect(PlanDays.start(of: "2026-12-06", weekStart: 7) == "2026-12-06")
        #expect(PlanDays.start(of: "2026-12-07", weekStart: 7) == "2026-12-06")
        #expect(PlanDays.monday(of: "2026-12-07") == "2026-12-07")
        #expect(PlanDays.monday(of: "2026-12-13") == "2026-12-07")
        #expect(PlanDays.monday(of: "2027-01-01") == "2026-12-28")
        #expect(PlanDays.week(from: "2026-12-28").last == "2027-01-03")
    }

    @Test func readsTheLocalDay() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Pacific/Auckland"))
        // 11:30 UTC on 7 December is already 8 December in Auckland.
        let date = try #require(PlanDays.date("2026-12-07")).addingTimeInterval(11.5 * 3600)
        #expect(PlanDays.localDay(date, calendar: calendar) == "2026-12-08")
        #expect(PlanDays.day(date) == "2026-12-07")
    }

    @MainActor @Test func readsGregorianDaysWhateverTheDeviceCalendar() throws {
        var buddhist = Calendar(identifier: .buddhist)
        buddhist.timeZone = try #require(TimeZone(identifier: "Europe/Berlin"))
        let date = try #require(PlanDays.date("2026-12-10")).addingTimeInterval(12 * 3600)
        #expect(PlanDays.localDay(date, calendar: buddhist) == "2026-12-10")
        let model = PlanCalendarModel(
            today: PlanDays.localDay(date, calendar: buddhist),
            requests: .init(
                week: { _, _ in PlanWeek(hasPlan: false, sessions: []) }, update: { _, _ in throw PlanUnavailable() }))
        #expect(model.monday == "2026-12-07")
    }
}

@Suite struct PlanSourceMappingTests {
    private static func session(
        _ id: UUID, date: String, sortOrder: Int = 0, kind: String, sport: String? = nil, status: String = "planned"
    ) -> Components.Schemas.PlannedSession {
        Components.Schemas.PlannedSession(
            id: id.uuidString.lowercased(), planId: UUID().uuidString, date: date, originalDate: nil,
            sortOrder: sortOrder, kind: kind, sport: sport, title: nil,
            targets: .init(durationS: 2700, distanceM: 10_000), status: status, createdAt: .now, updatedAt: .now)
    }

    @Test func mapsSessionsByDayAndOrder() {
        let (run, gym, rest) = (UUID(), UUID(), UUID())
        let plans = Components.Schemas.TrainingPlanList(items: [
            .init(
                id: UUID().uuidString, name: "Old", focus: "hybrid", status: "archived", source: "manual",
                startDate: "2026-01-05", endDate: "2026-02-01", createdAt: .now, updatedAt: .now)
        ])
        let sessions = Components.Schemas.PlannedSessionList(items: [
            Self.session(rest, date: "2026-12-09", kind: "rest", status: "future_status"),
            Self.session(gym, date: "2026-12-07", sortOrder: 1, kind: "strength", status: "skipped"),
            Self.session(run, date: "2026-12-07", kind: "endurance", sport: "run", status: "moved"),
        ])

        let week = APIPlanSource.week(plans: plans, sessions: sessions)

        #expect(!week.hasPlan)
        #expect(week.sessions.map(\.id) == [run, gym, rest])
        #expect(week.sessions[0].kind == .endurance(.run))
        #expect(week.sessions[0].status == .moved)
        #expect(week.sessions[0].isOpen)
        #expect(week.sessions[0].durationS == 2700)
        #expect(week.sessions[1].status == .skipped)
        #expect(!week.sessions[1].isOpen)
        #expect(week.sessions[2].status == .other)
    }
}

@MainActor @Suite struct PlanCalendarModelTests {
    @MainActor final class Box<Value> {
        var value: Value

        init(_ value: Value) {
            self.value = value
        }
    }

    /// An in-memory server: the week's sessions, and edits that follow the API's move rules.
    @MainActor final class FakePlan {
        var sessions: [PlannedSessionItem]
        var failUpdates = false
        var weekRequests: [String] = []
        /// While set, a week request reads the sessions, then waits in `held` until the test resumes it.
        var gated = false
        var held: CheckedContinuation<Void, Never>?

        init(_ sessions: [PlannedSessionItem]) {
            self.sessions = sessions
        }

        var requests: PlanCalendarModel.Requests {
            PlanCalendarModel.Requests(
                week: { [unowned self] from, to in
                    weekRequests.append(from)
                    let week = PlanWeek(hasPlan: true, sessions: sessions.filter { $0.day >= from && $0.day <= to })
                    if gated { await withCheckedContinuation { held = $0 } }
                    return week
                },
                update: { [unowned self] id, change in
                    if failUpdates { throw PlanUnavailable() }
                    guard let index = sessions.firstIndex(where: { $0.id == id }) else { throw PlanUnavailable() }
                    var session = sessions[index]
                    switch change {
                    case .move(let day):
                        if session.originalDay == nil { session.originalDay = session.day }
                        session.day = day
                        if session.originalDay == day { session.originalDay = nil }
                        session.status = session.originalDay == nil ? .planned : .moved
                    case .skip: session.status = .skipped
                    case .unskip: session.status = session.originalDay == nil ? .planned : .moved
                    }
                    sessions[index] = session
                    return session
                })
        }
    }

    @Test func loadsAndPagesWeeks() async {
        let run = PlannedSessionItem(id: UUID(), day: "2026-12-08", kind: .endurance(.run))
        let fake = FakePlan([run])
        let model = PlanCalendarModel(today: "2026-12-10", requests: fake.requests)
        await model.load()

        #expect(model.monday == "2026-12-07")
        #expect(model.days.count == 7)
        #expect(model.days[1].sessions == [run])
        await model.page(by: 1)
        #expect(model.monday == "2026-12-14")
        #expect(model.days.allSatisfy { $0.sessions.isEmpty })
        await model.showCurrentWeek()
        #expect(fake.weekRequests == ["2026-12-07", "2026-12-14", "2026-12-07"])
    }

    @Test func movesSkipsAndUnskips() async throws {
        let run = PlannedSessionItem(id: UUID(), day: "2026-12-07", kind: .endurance(.run))
        let gym = PlannedSessionItem(id: UUID(), day: "2026-12-09", kind: .strength)
        let fake = FakePlan([run, gym])
        let model = PlanCalendarModel(today: "2026-12-07", requests: fake.requests)
        await model.load()

        await model.apply(.move(to: "2026-12-08"), to: run.id)
        #expect(model.days[0].sessions.isEmpty)
        let moved = try #require(model.days[1].sessions.first)
        #expect(moved.status == .moved)
        #expect(moved.originalDay == "2026-12-07")

        // Out of the week: it leaves the screen.
        await model.apply(.move(to: "2026-12-15"), to: run.id)
        #expect(model.days.allSatisfy { !$0.sessions.contains { $0.id == run.id } })

        await model.apply(.skip, to: gym.id)
        #expect(model.days[2].sessions.first?.status == .skipped)
        await model.apply(.unskip, to: gym.id)
        #expect(model.days[2].sessions.first?.status == .planned)
        #expect(!model.changeFailed)
    }

    @Test func anEditSupersedesALoadThatStartedBeforeIt() async throws {
        let gym = PlannedSessionItem(id: UUID(), day: "2026-12-09", kind: .strength)
        let fake = FakePlan([gym])
        let model = PlanCalendarModel(today: "2026-12-07", requests: fake.requests)
        await model.load()

        // A refresh reads the week before the skip is stored, and its answer arrives after the skip's.
        fake.gated = true
        let refresh = Task { await model.load() }
        while fake.held == nil { await Task.yield() }
        fake.gated = false
        await model.apply(.skip, to: gym.id)
        #expect(model.days[2].sessions.first?.status == .skipped)
        fake.held?.resume()
        await refresh.value

        #expect(model.days[2].sessions.first?.status == .skipped)
        #expect(fake.weekRequests.count == 3)
    }

    @Test func keepsTheWeekWhenAnEditFails() async {
        let gym = PlannedSessionItem(id: UUID(), day: "2026-12-09", kind: .strength)
        let fake = FakePlan([gym])
        let model = PlanCalendarModel(today: "2026-12-07", requests: fake.requests)
        await model.load()
        fake.failUpdates = true

        await model.apply(.skip, to: gym.id)

        #expect(model.changeFailed)
        #expect(model.changing == nil)
        #expect(model.days[2].sessions == [gym])
    }

    @Test func failsTheLoadAndDropsStaleAnswers() async {
        let calls = Box(0)
        let model = PlanCalendarModel(
            today: "2026-12-07",
            requests: .init(
                week: { _, _ in
                    calls.value += 1
                    if calls.value == 1 { throw PlanUnavailable() }
                    return PlanWeek(hasPlan: false, sessions: [])
                },
                update: { _, _ in throw PlanUnavailable() }))
        await model.load()
        #expect(model.state == .failed)
        await model.load()
        #expect(model.state == .loaded(PlanWeek(hasPlan: false, sessions: [])))
    }

    @Test func boundRequestsStopAfterTheSessionEnds() async {
        let active = Box(true)
        let session = UUID()
        let fake = FakePlan([])
        let model = PlanCalendarModel(
            today: "2026-12-07",
            requests: fake.requests.bound(to: session, isActive: { $0 == session && active.value }))
        active.value = false
        await model.load()
        #expect(model.state == .loading)
        #expect(fake.weekRequests.isEmpty)
    }
}

@Suite struct PlanAdaptationMappingTests {
    private static func adaptation(
        weekStart: String, status: String = "applied", reasons: [String] = ["missed_week", "something_new"]
    ) -> Components.Schemas.PlanAdaptation {
        Components.Schemas.PlanAdaptation(
            id: UUID().uuidString, planId: UUID().uuidString, weekStart: weekStart, status: status,
            trigger: "scheduled", reasons: reasons, volumePercent: 60, maxZone: 2, summary: nil, changes: [],
            requestedAt: .now)
    }

    @Test func mapsAnAppliedAdaptationOfTheWeek() throws {
        let mapped = try #require(
            APIPlanSource.adaptation(Self.adaptation(weekStart: "2026-12-10"), from: "2026-12-07"))
        #expect(mapped.reasons == [.missedWeek])
        #expect(mapped.volumePercent == 60)
        #expect(mapped.maxZone == 2)
        #expect(mapped.summary == nil)
    }

    @Test func leavesOutOtherWeeksAndUnappliedOnes() {
        #expect(APIPlanSource.adaptation(Self.adaptation(weekStart: "2026-12-14"), from: "2026-12-07") == nil)
        #expect(APIPlanSource.adaptation(Self.adaptation(weekStart: "2026-11-30"), from: "2026-12-07") == nil)
        #expect(
            APIPlanSource.adaptation(Self.adaptation(weekStart: "2026-12-07", status: "unchanged"), from: "2026-12-07")
                == nil)
    }
}
