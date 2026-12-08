import Foundation

/// A meal to recognise: a description and/or a photo, for a meal of a day. Queued on the device until it reaches the
/// server, then kept with the server's id until the user confirms or discards its items.
public struct RecognitionRequest: Codable, Sendable, Hashable, Identifiable {
    public let id: UUID
    public let text: String?
    public let hasPhoto: Bool
    public let meal: DiaryMeal
    /// `YYYY-MM-DD`.
    public let date: String
    public let createdAt: Date
    /// The server's recognition, once sent; the photo is deleted then.
    public internal(set) var recognitionId: String?
    /// Why the last send failed for good (consent, quota); nil while it only waits for a connection. A queued request
    /// with a problem is sent again only when the user retries it.
    public internal(set) var problem: RecognitionProblem?

    public var isSent: Bool { recognitionId != nil }
}

/// The recognition requests of an account, in a folder next to its sync store: `queue.json` and each unsent photo as
/// `<id>.jpg`, so a meal photographed offline is recognised once the device is online again. A photo is deleted as soon
/// as it is uploaded, or with its request.
public actor RecognitionQueue {
    private let directory: URL?
    private var requests: [RecognitionRequest]
    /// Photos when there is no folder (tests, fixtures).
    private var memoryPhotos: [UUID: Data] = [:]
    /// Requests being sent, so a reconnect and the user's own start don't send one twice.
    private var sending: Set<UUID> = []
    private var closed = false

    /// `directory` nil: in memory only (tests, fixtures).
    public init(directory: URL?) {
        self.directory = directory
        requests =
            directory.flatMap { try? Data(contentsOf: $0.appending(path: "queue.json")) }
            .flatMap { try? JSONDecoder().decode([RecognitionRequest].self, from: $0) } ?? []
    }

    /// The account's queue folder, next to its sync store.
    public static func directory(account: UUID) throws -> URL {
        try SyncEngine.storeURL(account).deletingLastPathComponent()
            .appending(path: "recognitions-\(account.uuidString.lowercased())", directoryHint: .isDirectory)
    }

    /// Deletes an account's queue and photos, e.g. when the account is deleted.
    public static func delete(account: UUID) {
        if let directory = try? directory(account: account) { try? FileManager.default.removeItem(at: directory) }
    }

    /// Forgets every request and deletes the folder, for good: the session ended.
    public func close() {
        closed = true
        requests = []
        memoryPhotos = [:]
        if let directory { try? FileManager.default.removeItem(at: directory) }
    }

    public func all() -> [RecognitionRequest] { requests }

    public func request(_ id: UUID) -> RecognitionRequest? { requests.first { $0.id == id } }

    /// Stores a request and its photo on the device.
    public func enqueue(text: String?, photo: Data?, meal: DiaryMeal, date: String, now: Date = .now) throws
        -> RecognitionRequest
    {
        let request = RecognitionRequest(
            id: UUID(), text: text, hasPhoto: photo != nil, meal: meal, date: date, createdAt: now)
        if let photo { try store(photo, for: request.id) }
        requests.append(request)
        try save()
        return request
    }

    /// Sends a request that isn't sent yet. Returns it as it is now: sent, still waiting (offline) or with a problem.
    @discardableResult
    public func send(_ id: UUID, via remote: any RecognitionRemote) async -> RecognitionRequest? {
        guard let request = request(id), !request.isSent, sending.insert(id).inserted else { return request(id) }
        defer { sending.remove(id) }
        let photo = request.hasPhoto ? photo(for: id) : nil
        if request.hasPhoto, photo == nil {
            update(id) { $0.problem = .notFound }
            return self.request(id)
        }
        do {
            let recognition = try await remote.start(text: request.text, photo: photo)
            update(id) {
                $0.recognitionId = recognition.id
                $0.problem = nil
            }
            deletePhoto(id)
        } catch .unavailable {
            update(id) { $0.problem = nil }
        } catch {
            update(id) { $0.problem = error }
        }
        return self.request(id)
    }

    /// Sends every unsent request without a problem, oldest first.
    public func sendAll(via remote: any RecognitionRemote) async {
        for request in requests where !request.isSent && request.problem == nil {
            await send(request.id, via: remote)
        }
    }

    /// Clears a problem, so the request is sent again.
    public func retry(_ id: UUID) { update(id) { $0.problem = nil } }

    /// Deletes a request and its photo: confirmed or discarded.
    public func remove(_ id: UUID) {
        requests.removeAll { $0.id == id }
        deletePhoto(id)
        try? save()
    }

    func photo(for id: UUID) -> Data? {
        guard let directory else { return memoryPhotos[id] }
        return try? Data(contentsOf: photoURL(directory, id))
    }

    private func update(_ id: UUID, _ change: (inout RecognitionRequest) -> Void) {
        guard let index = requests.firstIndex(where: { $0.id == id }) else { return }
        change(&requests[index])
        try? save()
    }

    private func store(_ photo: Data, for id: UUID) throws {
        guard !closed else { return }
        guard let directory else {
            memoryPhotos[id] = photo
            return
        }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try photo.write(to: photoURL(directory, id), options: [.atomic, .completeFileProtection])
    }

    private func deletePhoto(_ id: UUID) {
        memoryPhotos[id] = nil
        if let directory { try? FileManager.default.removeItem(at: photoURL(directory, id)) }
    }

    private func save() throws {
        guard !closed, let directory else { return }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try JSONEncoder().encode(requests).write(
            to: directory.appending(path: "queue.json"),
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private func photoURL(_ directory: URL, _ id: UUID) -> URL {
        directory.appending(path: "\(id.uuidString.lowercased()).jpg")
    }
}
