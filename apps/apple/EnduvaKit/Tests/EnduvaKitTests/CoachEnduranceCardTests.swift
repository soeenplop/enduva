import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

/// The plan, sessions and activity cards as the API sends them (#86 phase 3).
@Suite struct CoachEnduranceCardTests {
    private let id = "00000000-0000-4000-8000-0000000000a1"

    private func content(_ kind: String, _ payload: String) throws -> CoachCard.Content? {
        let json = """
            {"id":"00000000-0000-4000-8000-000000000001","kind":"\(kind)","action":"updated","\(kind)":\(payload)}
            """
        return APICoachSource.card(
            try JSONDecoder().decode(Components.Schemas.CoachCard.self, from: Data(json.utf8)))?.content
    }

    private func session(
        _ date: String, movedFrom: String = "null", kind: String = "endurance", status: String = "planned",
        change: String = "changed"
    ) -> String {
        """
        {"sessionId":"\(id)","date":"\(date)","movedFrom":\(movedFrom),"kind":"\(kind)","sport":"run",
          "title":"Easy run","durationS":2700,"distanceM":null,"zone":2,"status":"\(status)","change":"\(change)"}
        """
    }

    @Test func decodesAPlanByWeek() throws {
        let planId = try #require(UUID(uuidString: id))
        let content = try content(
            "plan",
            """
            {"planId":"\(id)","name":"10K","status":"active","startDate":"2026-12-14","endDate":"2027-02-07",
              "sessionCount":24,"weeks":[{"startDate":"2026-12-14","sessions":3,"durationS":9000}],"sessions":[]}
            """)
        #expect(
            content
                == .plan(
                    CoachPlanCard(
                        planId: planId, name: "10K", startDate: "2026-12-14", endDate: "2027-02-07", sessionCount: 24,
                        weeks: [.init(startDate: "2026-12-14", sessions: 3, durationS: 9000)])))
    }

    @Test func decodesMovedAndRemovedSessions() throws {
        let sessionId = try #require(UUID(uuidString: id))
        let content = try content(
            "sessions",
            """
            {"planId":"\(id)","planName":"10K","sessions":[
              \(session("2026-12-15", status: "planned", change: "removed")),
              \(session("2026-12-20", movedFrom: #""2026-12-19""#, status: "moved"))]}
            """)
        guard case .sessions(let card) = content else {
            Issue.record("expected a sessions card")
            return
        }
        #expect(card.sessions.map(\.change) == [.removed, .changed])
        #expect(
            card.sessions.last
                == CoachPlanSession(
                    session: PlannedSessionItem(
                        id: sessionId, day: "2026-12-20", originalDay: "2026-12-19", kind: .endurance(.run),
                        title: "Easy run", durationS: 2700, status: .moved),
                    zone: 2, change: .changed))
        // The calendar opens on a session that is still in the plan.
        #expect(card.firstDay == "2026-12-20")
    }

    @Test func decodesAnActivityAlsoOfAnUnknownSport() throws {
        let activityId = try #require(UUID(uuidString: id))
        let json = { (sport: String) in
            """
            {"activityId":"\(self.id)","title":null,"date":"2026-12-13","sport":"\(sport)","durationS":2900,
              "distanceM":10000,"speedMps":3.45,"rpe":6}
            """
        }
        for (name, sport) in [("run", ActivitySport.run), ("rowing", nil)] as [(String, ActivitySport?)] {
            #expect(
                try content("activity", json(name))
                    == .activity(
                        CoachActivityCard(
                            activityId: activityId, date: "2026-12-13", sport: sport, durationS: 2900,
                            distanceM: 10000, speedMps: 3.45, rpe: 6)))
        }
    }

    @MainActor @Test func theCalendarOpensOnTheWeekOfADay() {
        let requests = PlanCalendarModel.Requests(
            week: { _, _ in PlanWeek(hasPlan: true, sessions: []) }, update: { _, _ in throw PlanUnavailable() })
        let model = PlanCalendarModel(today: "2026-12-14", day: "2026-12-27", requests: requests)
        #expect(model.monday == "2026-12-21")
        #expect(model.currentMonday == "2026-12-14")
    }
}
