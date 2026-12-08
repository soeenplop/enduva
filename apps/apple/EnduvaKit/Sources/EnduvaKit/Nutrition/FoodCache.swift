import Foundation

/// Catalog foods this device has read or marked as favourite, kept in a file of the account, so a favourite can be
/// logged offline with its values and servings. Catalog data, not health data.
public actor FoodCache {
    private let file: URL?
    private var foods: [String: LoggableFood]

    /// `file` nil: in memory only (tests, fixtures).
    public init(file: URL?) {
        self.file = file
        foods =
            file.flatMap { try? Data(contentsOf: $0) }
            .flatMap { try? JSONDecoder().decode([String: LoggableFood].self, from: $0) } ?? [:]
    }

    /// The account's cache file, next to its sync store.
    public static func file(account: UUID) throws -> URL {
        try SyncEngine.storeURL(account).deletingLastPathComponent()
            .appending(path: "foods-\(account.uuidString.lowercased()).json")
    }

    var fileURL: URL? { file }

    public func food(_ id: String) -> LoggableFood? { foods[id] }

    /// Keeps a catalog food; custom foods live in the sync store.
    public func remember(_ food: LoggableFood) {
        guard food.source != .custom, foods[food.id] != food else { return }
        foods[food.id] = food
        guard let file, let data = try? JSONEncoder().encode(foods) else { return }
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
