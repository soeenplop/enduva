import Foundation
import Testing

@testable import EnduvaKit

/// A catalog search that answers from a fixed list, or fails like a lost connection.
actor StubExerciseSearch: ExerciseSearching {
    var offline = false
    let exercises: [ExerciseInfo]

    init(_ exercises: [ExerciseInfo]) { self.exercises = exercises }

    func setOffline(_ value: Bool) { offline = value }

    func search(_ query: String) async throws -> [ExerciseInfo] {
        guard !offline else { throw URLError(.notConnectedToInternet) }
        return exercises.filter { query.isEmpty || $0.name.localizedStandardContains(query) }
    }
}

@Suite struct ExerciseCatalogTests {
    let bench = ExerciseInfo(id: .v7(), name: "Bench Press")
    let squat = ExerciseInfo(id: .v7(), name: "Back Squat")

    @Test func searchesOfflineInTheExercisesItHasSeen() async throws {
        let file = FileManager.default.temporaryDirectory.appending(path: "exercises-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: file) }
        let remote = StubExerciseSearch([bench, squat])
        let catalog = ExerciseCatalog(remote: remote, file: file)
        #expect(await catalog.search("bench") == [bench])

        await remote.setOffline(true)
        #expect(await catalog.search("BENCH") == [bench])
        #expect(await catalog.search("squat").isEmpty)

        // A new catalog on the same file still knows the names.
        let reopened = ExerciseCatalog(remote: remote, file: file)
        #expect(await reopened.names() == [bench.id: "Bench Press"])
        #expect(await reopened.search("") == [bench])
    }
}
