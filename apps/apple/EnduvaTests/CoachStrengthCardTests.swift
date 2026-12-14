import EnduvaKit
import SwiftUI
import Testing

@testable import Enduva

@MainActor struct CoachStrengthCardTests {
    @Test func writesEqualSetsInALine() {
        let english = Locale(identifier: "en_US")
        let german = Locale(identifier: "de_DE")
        #expect(CoachSetFormat.sets(CoachSets(count: 3, reps: 8, weightKg: 80), locale: english) == "3 × 8 · 80 kg")
        #expect(
            CoachSetFormat.sets(CoachSets(count: 4, reps: 6, repsMax: 8, weightKg: 82.5), locale: german)
                == "4 × 6–8 · 82,5 kg")
        #expect(CoachSetFormat.sets(CoachSets(count: 3, durationS: 45), locale: english) == "3 × 45 s")
        #expect(CoachSetFormat.sets(CoachSets(count: 1, distanceM: 40), locale: english) == "1 × 40 m")
        #expect(CoachSetFormat.seconds(150) == "2:30 min")
    }

    /// The cards lay out and draw, also a deleted exercise and an undone change.
    @Test func rendersTheCards() {
        let exercises = [
            CoachCardExercise(
                name: "Bench press", restS: 120,
                sets: [CoachSets(count: 1, kind: "warmup", reps: 5, weightKg: 40), CoachSets(count: 3, reps: 8)]),
            CoachCardExercise(name: nil, sets: [CoachSets(count: 2)]),
        ]
        let contents: [CoachCard.Content] = [
            .workout(
                CoachWorkoutCard(
                    workoutId: UUID(), title: "Push", date: "2026-12-13", durationMin: 45, volumeKg: 1920, rpe: 7,
                    exercises: exercises)),
            .routine(CoachRoutineCard(routineId: UUID(), name: "Upper body", exercises: exercises)),
        ]
        for content in contents {
            for undoneAt in [nil, Date.now] {
                let card = CoachCard(id: UUID(), action: .created, undoneAt: undoneAt, content: content)
                let view = CoachChangeCard(card: card, undoing: false, undo: {}, open: {}).frame(width: 360)
                let image = ImageRenderer(content: view).uiImage
                #expect((image?.size.height ?? 0) > 150)
            }
        }
    }

    /// Like on the web: a removed object has no link, and undoing a deletion brings it back.
    @Test func knowsWhetherTheObjectStillExists() {
        let routine = CoachCard.Content.routine(CoachRoutineCard(routineId: UUID(), name: "Push", exercises: []))
        let gone = { (action: CoachCard.Action, undoneAt: Date?) in
            CoachCard(id: UUID(), action: action, undoneAt: undoneAt, content: routine).isGone
        }
        #expect(!gone(.created, nil) && gone(.created, .now))
        #expect(gone(.deleted, nil) && !gone(.deleted, .now))
        #expect(!gone(.updated, nil) && !gone(.updated, .now))
    }
}
