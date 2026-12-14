import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

/// The strength cards as the API sends them (#86 phase 2).
@Suite struct CoachStrengthCardTests {
    private func card(_ json: String) throws -> CoachCard? {
        APICoachSource.card(try JSONDecoder().decode(Components.Schemas.CoachCard.self, from: Data(json.utf8)))
    }

    @Test func decodesAWorkout() throws {
        let card = try card(
            """
            {"id":"00000000-0000-4000-8000-000000000001","kind":"workout","action":"created","workout":{
              "workoutId":"00000000-0000-4000-8000-0000000000a1","title":"Push","date":"2026-12-13","durationMin":45,
              "volumeKg":1920,"rpe":null,"exercises":[{"name":"Bench press","sets":[
                {"count":1,"kind":"warmup","reps":5,"weightKg":40,"durationS":null,"distanceM":null},
                {"count":3,"kind":"normal","reps":8,"weightKg":80,"durationS":null,"distanceM":null}]}]}}
            """)
        let id = try #require(UUID(uuidString: "00000000-0000-4000-8000-0000000000a1"))
        #expect(card?.action == .created)
        #expect(
            card?.content
                == .workout(
                    CoachWorkoutCard(
                        workoutId: id, title: "Push", date: "2026-12-13", durationMin: 45, volumeKg: 1920,
                        exercises: [
                            CoachCardExercise(
                                name: "Bench press",
                                sets: [
                                    CoachSets(count: 1, kind: "warmup", reps: 5, weightKg: 40),
                                    CoachSets(count: 3, reps: 8, weightKg: 80),
                                ])
                        ])))
    }

    @Test func decodesARoutineWithRestAndRepRange() throws {
        let card = try card(
            """
            {"id":"00000000-0000-4000-8000-000000000001","kind":"routine","action":"updated","routine":{
              "routineId":"00000000-0000-4000-8000-0000000000b1","name":"Upper body","exercises":[
                {"name":null,"restS":120,"sets":[{"count":4,"kind":"normal","reps":6,"repsMax":8,"weightKg":82.5,
                  "durationS":null,"distanceM":null}]}]}}
            """)
        guard case .routine(let routine) = card?.content else {
            Issue.record("expected a routine card")
            return
        }
        #expect(routine.name == "Upper body")
        #expect(
            routine.exercises == [
                CoachCardExercise(
                    name: nil, restS: 120, sets: [CoachSets(count: 4, reps: 6, repsMax: 8, weightKg: 82.5)])
            ])
    }

    @Test func aStrengthCardWithoutItsPayloadIsSkipped() throws {
        #expect(
            try card(#"{"id":"00000000-0000-4000-8000-000000000001","kind":"workout","action":"created"}"#) == nil)
    }
}
