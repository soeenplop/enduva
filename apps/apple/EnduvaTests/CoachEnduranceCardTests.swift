import EnduvaKit
import SwiftUI
import Testing

@testable import Enduva

@MainActor struct CoachEnduranceCardTests {
    private func session(
        _ day: String, from: String? = nil, kind: PlannedSessionItem.Kind = .endurance(.run),
        status: PlannedSessionItem.Status = .planned, change: CoachPlanSession.Change = .added
    ) -> CoachPlanSession {
        CoachPlanSession(
            session: PlannedSessionItem(
                id: UUID(), day: day, originalDay: from, kind: kind, durationS: 2700, status: status),
            zone: 2, change: change)
    }

    private func plan(sessions: [CoachPlanSession]) -> CoachPlanCard {
        CoachPlanCard(
            planId: UUID(), name: "10K", startDate: "2026-12-14", endDate: "2027-05-02", sessionCount: 60,
            weeks: (0..<20).map {
                .init(startDate: PlanDays.add(7 * $0, to: "2026-12-14"), sessions: 3, durationS: 9000)
            }, sessions: sessions)
    }

    @Test func writesTargetsAndFacts() {
        #expect(CoachPlanFormat.targets(session("2026-12-15"))?.hasSuffix(" · Z2") == true)
        let english = Locale(identifier: "en_US")
        var activity = CoachActivityCard(
            activityId: UUID(), date: "2026-12-13", sport: .run, durationS: 2900, distanceM: 10_000,
            speedMps: 10_000 / 2900, rpe: 6)
        #expect(CoachPlanFormat.facts(activity, locale: english) == "10.0 km · 48:20 · 4:50 min/km · RPE 6")
        activity.distanceM = nil
        activity.speedMps = nil
        activity.rpe = nil
        #expect(CoachPlanFormat.facts(activity, locale: english) == "48:20")
    }

    /// The cards lay out and draw: a short plan by day, a long one by week, every session state and an activity.
    @Test func rendersTheCards() throws {
        let sessions = [
            session("2026-12-15"),
            session("2026-12-16", kind: .strength, status: .done, change: .changed),
            session("2026-12-18", kind: .endurance(.ride), status: .skipped, change: .changed),
            session("2026-12-20", from: "2026-12-19", status: .moved, change: .changed),
            session("2026-12-21", kind: .endurance(.swim_pool), change: .removed),
        ]
        let contents: [(CoachCard.Content, CGFloat)] = [
            (.plan(plan(sessions: sessions)), 300),
            (.plan(plan(sessions: [])), 400),
            (.sessions(CoachSessionsCard(planId: UUID(), planName: "10K", sessions: sessions)), 300),
            (
                .activity(
                    CoachActivityCard(
                        activityId: UUID(), date: "2026-12-13", sport: .run, durationS: 2900, distanceM: 10_000)), 120
            ),
        ]
        for (index, (content, minHeight)) in contents.enumerated() {
            for undoneAt in [nil, Date.now] {
                let card = CoachCard(id: UUID(), action: .created, undoneAt: undoneAt, content: content)
                let view = CoachChangeCard(card: card, undoing: false, undo: {}, open: {}).frame(width: 360)
                let renderer = ImageRenderer(content: view)
                renderer.scale = 2
                let image = renderer.uiImage
                #expect((image?.size.height ?? 0) > minHeight, "card \(index)")
                if undoneAt == nil, let data = image?.pngData() {
                    Attachment.record(data, named: "card-\(index).png")
                }
            }
        }
    }
}
