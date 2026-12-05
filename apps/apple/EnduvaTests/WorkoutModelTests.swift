import EnduvaKit
import Foundation
import Testing

@testable import Enduva

/// A sync server that is never reachable: everything stays in the outbox.
private struct Unreachable: SyncTransport {
    func push(_: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult] { throw .unavailable }
    func pull(cursor _: String?, limit _: Int) async throws(SyncTransportError) -> SyncChanges { throw .unavailable }
    func snapshot(page _: String?) async throws(SyncTransportError) -> SyncSnapshotPage { throw .unavailable }
}

private struct NoExercises: ExerciseSearching {
    func search(_: String) async throws -> [ExerciseInfo] { [] }
}

/// `WorkoutModel` saves typed weight and reps before actions that read the sets.
@MainActor struct WorkoutModelTests {
    let model: WorkoutModel

    init() throws {
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: UUID(), transport: Unreachable())
        model = WorkoutModel(
            logger: WorkoutLogger(engine: engine), catalog: ExerciseCatalog(remote: NoExercises(), file: nil),
            sync: {})
    }

    private func typeIntoFirstSet() async throws -> LoggedExercise {
        await model.start(nil, title: "Push")
        await model.add(ExerciseInfo(id: .v7(), name: "Bench Press"))
        let exercise = try #require(model.active?.exercises.first)
        model.draft(try #require(exercise.sets.first), weightKg: 80, reps: 8)
        return exercise
    }

    @Test func addSetCopiesTheTypedValuesNotStaleOnes() async throws {
        let exercise = try await typeIntoFirstSet()
        await model.addSet(to: exercise)
        let sets = try #require(model.active?.exercises.first?.sets)
        #expect(sets.map(\.data.weightKg) == [80, 80] && sets.map(\.data.reps) == [8, 8])
    }

    @Test func finishKeepsTheTypedValues() async throws {
        _ = try await typeIntoFirstSet()
        let finished = try #require(await model.finish())
        #expect(finished.sets.map(\.data.weightKg) == [80] && finished.sets.map(\.data.reps) == [8])
    }
}
