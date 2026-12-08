import Foundation

/// Catalog foods this device has read or marked as favourite, kept in a file of the account, so a favourite can be
/// logged offline with its values and servings. Catalog data, not health data.
public actor FoodCache {
    private let file: URL?
    private var foods: [String: LoggableFood]
    /// Set by `close()`: later writes are dropped, so a food request still in flight can't recreate the file.
    private var closed = false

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

    /// Deletes an account's cache file, e.g. when the account is deleted. The open cache is closed by the session's
    /// end (`close()`), so it can't write the file again.
    public static func delete(account: UUID) {
        if let file = try? file(account: account) { try? FileManager.default.removeItem(at: file) }
    }

    /// Forgets every food and deletes the file, for good: the session ended (sign-out, account switch or deletion).
    public func close() {
        closed = true
        foods = [:]
        if let file { try? FileManager.default.removeItem(at: file) }
    }

    public func food(_ id: String) -> LoggableFood? { foods[id] }

    /// Keeps a catalog food; custom foods live in the sync store.
    public func remember(_ food: LoggableFood) {
        guard !closed, food.source != .custom, foods[food.id] != food else { return }
        foods[food.id] = food
        guard let file, let data = try? JSONEncoder().encode(foods) else { return }
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
