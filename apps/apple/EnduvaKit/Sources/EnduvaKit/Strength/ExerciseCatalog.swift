import EnduvaAPIClient
import Foundation

/// A catalog exercise as the picker and the logging screen show it.
public struct ExerciseInfo: Codable, Sendable, Hashable, Identifiable {
    public let id: UUID
    public let name: String

    public init(id: UUID, name: String) {
        self.id = id
        self.name = name
    }
}

/// Searches the exercise catalog.
public protocol ExerciseSearching: Sendable {
    func search(_ query: String) async throws -> [ExerciseInfo]
    /// One exercise by id, e.g. a routine's exercise this device never searched for; nil when it can't be read.
    func exercise(_ id: UUID) async -> ExerciseInfo?
}

extension ExerciseSearching {
    public func exercise(_: UUID) async -> ExerciseInfo? { nil }
}

/// Searches `GET /v1/exercises` in the app's language.
public struct APIExerciseSearch: ExerciseSearching {
    struct Unavailable: Error {}

    private let client: Client
    private let locale: Components.Schemas.ExerciseLocale

    public init(client: Client, language: String? = Locale.current.language.languageCode?.identifier) {
        self.client = client
        locale = language == "de" ? .de : .en
    }

    public func search(_ query: String) async throws -> [ExerciseInfo] {
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        let input = Operations.listExercises.Input.Query(
            q: trimmed.isEmpty ? nil : trimmed, locale: locale, limit: 50)
        guard case .ok(let response) = try await client.listExercises(query: input) else { throw Unavailable() }
        return try response.body.json.items.compactMap { item in
            UUID(uuidString: item.id).map { ExerciseInfo(id: $0, name: item.name) }
        }
    }

    public func exercise(_ id: UUID) async -> ExerciseInfo? {
        let input = Operations.getExercise.Input(path: .init(id: id.wire), query: .init(locale: locale))
        guard case .ok(let response) = try? await client.getExercise(input), let item = try? response.body.json
        else { return nil }
        return ExerciseInfo(id: id, name: item.name)
    }
}

/// The exercises this device has seen, kept in a file so names and search work offline. Exercise names aren't
/// health data.
public actor ExerciseCatalog {
    private let remote: any ExerciseSearching
    private let file: URL?
    private let ticket: SessionTicket
    private var known: [UUID: ExerciseInfo]

    /// `file` nil keeps the cache in memory only (tests, fixtures). Once `ticket`'s session ends, the catalog no
    /// longer writes: a lookup still in flight at the wipe can't recreate the deleted file.
    public init(remote: any ExerciseSearching, file: URL?, ticket: SessionTicket = .unbound) {
        self.remote = remote
        self.file = file
        self.ticket = ticket
        let cached = file.flatMap { try? Data(contentsOf: $0) }
            .flatMap { try? JSONDecoder().decode([ExerciseInfo].self, from: $0) }
        known = Dictionary((cached ?? []).map { ($0.id, $0) }) { first, _ in first }
    }

    /// The cache file of one account, next to its sync store.
    public static func file(account: UUID) throws -> URL {
        try SyncEngine.storeURL(account).deletingLastPathComponent()
            .appending(path: "exercises-\(account.uuidString.lowercased()).json")
    }

    /// The catalog's matches; offline, the known exercises whose name contains the query.
    public func search(_ query: String) async -> [ExerciseInfo] {
        if let found = try? await remote.search(query) {
            remember(found)
            return found
        }
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        return known.values.filter { trimmed.isEmpty || $0.name.localizedStandardContains(trimmed) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// The names of known exercises.
    public func names() -> [UUID: String] { known.mapValues(\.name) }

    /// The names of known exercises, after looking up those of `ids` it doesn't know yet (offline they stay unknown).
    public func names(resolving ids: some Sequence<UUID>) async -> [UUID: String] {
        var found: [ExerciseInfo] = []
        for id in Set(ids) where known[id] == nil {
            if let exercise = await remote.exercise(id) { found.append(exercise) }
        }
        if !found.isEmpty { remember(found) }
        return names()
    }

    public func remember(_ exercises: [ExerciseInfo]) {
        let known = known.merging(exercises.map { ($0.id, $0) }) { _, new in new }
        ticket.ifCurrent {
            self.known = known
            guard let file, let data = try? JSONEncoder().encode(Array(known.values)) else { return }
            try? data.write(to: file, options: .atomic)
        }
    }
}
