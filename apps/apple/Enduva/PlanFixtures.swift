#if DEBUG
    import EnduvaKit
    import SwiftUI

    /// A synthetic plan week for the UI tests' fixture launch (`-ui-test-plan-fixtures`): this week's run on Monday,
    /// strength on Wednesday and a rest day on Friday, with edits that follow the API's rules in memory.
    enum PlanFixtures {
        static let launchArgument = "-ui-test-plan-fixtures"

        @MainActor final class Server {
            var sessions: [PlannedSessionItem]

            init(today: String) {
                let monday = PlanDays.monday(of: today)
                sessions = [
                    PlannedSessionItem(
                        id: UUID(), day: monday, kind: .endurance(.run), durationS: 2700, distanceM: 10_000),
                    PlannedSessionItem(
                        id: UUID(), day: PlanDays.add(2, to: monday), kind: .strength, title: "Full body"),
                    PlannedSessionItem(id: UUID(), day: PlanDays.add(4, to: monday), kind: .rest),
                ]
            }

            var requests: PlanCalendarModel.Requests {
                PlanCalendarModel.Requests(
                    week: { [unowned self] from, to in
                        PlanWeek(hasPlan: true, sessions: sessions.filter { $0.day >= from && $0.day <= to })
                    },
                    update: { [unowned self] id, change in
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

        struct CalendarView: View {
            @State private var server = Server(today: PlanDays.localDay(.now, calendar: .current))

            var body: some View {
                PlanCalendarView(
                    model: PlanCalendarModel(
                        today: PlanDays.localDay(.now, calendar: .current), requests: server.requests))
            }
        }
    }
#endif
