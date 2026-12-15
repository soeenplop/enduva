import Foundation

/// A meal to recognise: a description and/or a photo, for a meal of a day. Queued on the device until it reaches the
/// server, then kept with the server's id until the user confirms or discards its items.
public struct RecognitionRequest: Codable, Sendable, Hashable, Identifiable {
    /// Also the recognition's id on the server: chosen here and stored before the first send, so a retry after a lost
    /// answer gets the same recognition back instead of creating a second one.
    public let id: UUID
    public let text: String?
    public let hasPhoto: Bool
    public let meal: DiaryMeal
    /// `YYYY-MM-DD`.
    public let date: String
    public let createdAt: Date
    /// The server id of the current attempt when it isn't `id`: a new one after an attempt expired before its photo
    /// arrived (`RecognitionProblem.expired`), so a retry creates a new recognition with the photo still on the device.
    public internal(set) var attemptId: UUID?
    /// The server's recognition, once sent; the photo is deleted then.
    public internal(set) var recognitionId: String?
    /// Why the last send failed for good (consent, quota); nil while it only waits for a connection. A queued request
    /// with a problem is sent again only when the user retries it.
    public internal(set) var problem: RecognitionProblem?
    /// For the ingredients of a recipe or dish being edited (#649), not the diary: the session of the sheet it
    /// belongs to. The diary never lists it, and it lives only as long as that sheet. Missing in queues stored before,
    /// which hold only diary requests.
    public let ingredientSession: UUID?
    public var forIngredients: Bool { ingredientSession != nil }

    public var isSent: Bool { recognitionId != nil }

    init(
        id: UUID, text: String?, hasPhoto: Bool, meal: DiaryMeal, date: String, createdAt: Date,
        ingredientSession: UUID? = nil
    ) {
        self.id = id
        self.text = text
        self.hasPhoto = hasPhoto
        self.meal = meal
        self.date = date
        self.createdAt = createdAt
        self.ingredientSession = ingredientSession
    }
}

/// The recognition requests of an account, in a folder next to its sync store: `queue.json` and each unsent photo as
/// `<id>.jpg`, so a meal photographed offline is recognised once the device is online again. A photo is written
/// before its entry and deleted only after the entry no longer needs it; opening the queue deletes photos no unsent
/// entry needs and marks unsent entries whose photo is gone. Sends run one at a time, oldest first.
public actor RecognitionQueue {
    private let directory: URL?
    private let writeIndex: @Sendable (Data, URL) throws -> Void
    private var requests: [RecognitionRequest]
    /// Photos when there is no folder (tests, fixtures).
    private var memoryPhotos: [UUID: Data] = [:]
    /// The last send in line: each send waits for the one before, so drains and the user's starts keep their order.
    private var tail: Task<Void, Never>?
    private var sends: [UUID: Task<Void, Never>] = [:]
    private var closed = false

    /// `directory` nil: in memory only (tests, fixtures).
    public init(directory: URL?) {
        self.init(directory: directory) { data, url in
            try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    init(directory: URL?, writeIndex: @escaping @Sendable (Data, URL) throws -> Void) {
        self.directory = directory
        self.writeIndex = writeIndex
        requests =
            directory.flatMap { try? Data(contentsOf: $0.appending(path: "queue.json")) }
            .flatMap { try? JSONDecoder().decode([RecognitionRequest].self, from: $0) } ?? []
        if let directory { requests = Self.reconcile(requests, in: directory) }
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

    /// Cancels sends and deletes the queue and photos when the session ends.
    public func close() {
        closed = true
        for task in sends.values { task.cancel() }
        requests = []
        memoryPhotos = [:]
        if let directory { try? FileManager.default.removeItem(at: directory) }
    }

    public func all() -> [RecognitionRequest] { requests }

    public func request(_ id: UUID) -> RecognitionRequest? { requests.first { $0.id == id } }

    /// Stores a request and its photo on the device: the photo first, then the entry; if the entry can't be saved, the
    /// photo is deleted again.
    public func enqueue(
        text: String?, photo: Data?, meal: DiaryMeal, date: String, ingredientSession: UUID? = nil,
        now: Date = .now
    ) throws -> RecognitionRequest {
        guard !closed else { throw CocoaError(.userCancelled) }
        let request = RecognitionRequest(
            id: UUID(), text: text, hasPhoto: photo != nil, meal: meal, date: date, createdAt: now,
            ingredientSession: ingredientSession)
        if let photo { try store(photo, for: request.id) }
        requests.append(request)
        do {
            try save()
        } catch {
            requests.removeLast()
            deletePhoto(request.id)
            throw error
        }
        return request
    }

    /// Sends a request that isn't sent yet, after the sends before it. Returns it as it is now: sent, still waiting
    /// (offline) or with a problem; nil once it is gone.
    @discardableResult
    public func send(_ id: UUID, via remote: any RecognitionRemote) async -> RecognitionRequest? {
        await scheduleSend(id, via: remote)?.value
        return request(id)
    }

    func scheduleSend(_ id: UUID, via remote: any RecognitionRemote) -> Task<Void, Never>? {
        if let scheduled = sends[id] { return scheduled }
        guard !closed, let request = request(id), !request.isSent else { return nil }
        let previous = tail
        let task = Task {
            await previous?.value
            await sendNow(id, via: remote)
            sends[id] = nil
        }
        sends[id] = task
        tail = task
        return task
    }

    /// Sends every unsent request without a problem, oldest first.
    public func sendAll(via remote: any RecognitionRemote) async {
        // Reserve the entire batch before suspending so later sends join behind it.
        for request in requests where !request.isSent && request.problem == nil {
            _ = scheduleSend(request.id, via: remote)
        }
        await tail?.value
    }

    /// Clears a problem, so the request is sent again.
    public func retry(_ id: UUID) { update(id) { $0.problem = nil } }

    /// Deletes a request and its photo: confirmed or discarded.
    public func remove(_ id: UUID) {
        guard request(id) != nil else { return }
        sends[id]?.cancel()
        requests.removeAll { $0.id == id }
        saveAfterDiscard()
        deletePhoto(id)
    }

    /// Deletes every request for ingredients (#649) but those of the open sheet's session, sent or not, with its
    /// photo: their sheet is closed.
    public func dropIngredients(except session: UUID? = nil) {
        let stale = { (request: RecognitionRequest) in request.forIngredients && request.ingredientSession != session }
        let ids = requests.filter(stale).map(\.id)
        guard !ids.isEmpty else { return }
        for id in ids { sends[id]?.cancel() }
        requests.removeAll(where: stale)
        saveAfterDiscard()
        for id in ids { deletePhoto(id) }
    }

    /// Deletes every request not sent yet, with its photo: a consent they need was withdrawn.
    public func dropUnsent() {
        let unsent = requests.filter { !$0.isSent }.map(\.id)
        guard !unsent.isEmpty else { return }
        for id in unsent { sends[id]?.cancel() }
        requests.removeAll { !$0.isSent }
        saveAfterDiscard()
        for id in unsent { deletePhoto(id) }
    }

    func photo(for id: UUID) -> Data? {
        guard let directory else { return memoryPhotos[id] }
        return try? Data(contentsOf: photoURL(directory, id))
    }

    private func sendNow(_ id: UUID, via remote: any RecognitionRemote) async {
        guard !closed, !Task.isCancelled, let request = request(id), !request.isSent else { return }
        let photo = request.hasPhoto ? photo(for: id) : nil
        if request.hasPhoto, photo == nil {
            update(id) { $0.problem = .notFound }
            return
        }
        do {
            let recognition = try await remote.start(id: request.attemptId ?? id, text: request.text, photo: photo)
            guard !Task.isCancelled else { return }
            // The photo goes only once the entry says it was sent; otherwise a relaunch retries with the same id.
            let recorded = update(id) {
                $0.recognitionId = recognition.id
                $0.problem = nil
            }
            if recorded { deletePhoto(id) }
        } catch .unavailable {
            update(id) { $0.problem = nil }
        } catch .expired {
            // That attempt is over on the server; keep the photo and retry under a new id.
            update(id) {
                $0.attemptId = UUID()
                $0.problem = .expired
            }
        } catch {
            update(id) { $0.problem = error }
        }
    }

    /// Changes a request and saves the queue; false when it is gone or the save failed (the change stays in memory).
    @discardableResult
    private func update(_ id: UUID, _ change: (inout RecognitionRequest) -> Void) -> Bool {
        guard !closed, let index = requests.firstIndex(where: { $0.id == id }) else { return false }
        change(&requests[index])
        do {
            try save()
            return true
        } catch {
            return false
        }
    }

    private func store(_ photo: Data, for id: UUID) throws {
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
        try writeIndex(JSONEncoder().encode(requests), directory.appending(path: "queue.json"))
    }

    private func saveAfterDiscard() {
        do {
            try save()
        } catch {
            // Invalidate the stale snapshot, then retry with the space it freed.
            guard let directory else { return }
            try? FileManager.default.removeItem(at: directory.appending(path: "queue.json"))
            try? save()
        }
    }

    private func photoURL(_ directory: URL, _ id: UUID) -> URL {
        Self.photoURL(directory, id)
    }

    private static func photoURL(_ directory: URL, _ id: UUID) -> URL {
        directory.appending(path: "\(id.uuidString.lowercased()).jpg")
    }

    /// After a crash or a failed save: deletes photos no unsent request needs, and marks an unsent request whose
    /// photo is gone, so the user can discard it.
    static func reconcile(_ requests: [RecognitionRequest], in directory: URL) -> [RecognitionRequest] {
        let fileManager = FileManager.default
        let needed = Set(
            requests.filter { $0.hasPhoto && !$0.isSent }.map { photoURL(directory, $0.id).lastPathComponent })
        let files = (try? fileManager.contentsOfDirectory(atPath: directory.path())) ?? []
        for file in files where file.hasSuffix(".jpg") && !needed.contains(file) {
            try? fileManager.removeItem(at: directory.appending(path: file))
        }
        return requests.map { request in
            guard request.hasPhoto, !request.isSent, request.problem == nil,
                !fileManager.fileExists(atPath: photoURL(directory, request.id).path())
            else { return request }
            var marked = request
            marked.problem = .notFound
            return marked
        }
    }
}
