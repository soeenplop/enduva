import Foundation
import SwiftData

/// A synced entity type: the API registry's wire key and the payload its contract describes. The engine is generic
/// over these, so a new entity (e.g. activities) only declares a type like this.
public protocol SyncEntity {
    associatedtype Payload: Codable & Sendable
    /// The wire name in the API's entity registry, e.g. `activity`.
    static var key: String { get }
    /// The payload as the JSON object the API expects. The default uses ISO 8601 dates.
    static func encode(_ payload: Payload) throws -> Data
    static func decode(_ data: Data) throws -> Payload
}

extension SyncEntity {
    public static func encode(_ payload: Payload) throws -> Data { try SyncJSON.encoder.encode(payload) }
    public static func decode(_ data: Data) throws -> Payload { try SyncJSON.decoder.decode(Payload.self, from: data) }
}

enum SyncJSON {
    static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = .sortedKeys
        return encoder
    }()
    static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }()
}

/// A live entity as the app shows it, unsent changes included.
public struct SyncItem<Payload: Sendable>: Sendable, Identifiable {
    public let id: UUID
    public let version: Int
    public let payload: Payload
    /// True while a change to it waits in the outbox.
    public let pending: Bool

    public init(id: UUID, version: Int, payload: Payload, pending: Bool) {
        self.id = id
        self.version = version
        self.payload = payload
        self.pending = pending
    }
}

public enum SyncStoreError: Error, Equatable {
    case exists
    case notFound
    /// Changed only through `restore` while deleted.
    case deleted
    case notDeleted
    /// The store belongs to another account.
    case otherAccount
}

public enum SyncRowState: Sendable, Equatable {
    case live
    case deleted
    case absent
}

/// The offline-first sync engine (ADR-0004): a SwiftData store of synced rows, an outbox of mutations, and push, pull
/// and full resync against an injected transport.
///
/// Every local change writes the row and its outbox entry in one save, so a crash or a suspended app never leaves one
/// without the other. An actor with its own context: safe to call from the UI and from background tasks.
public actor SyncEngine: ModelActor {
    nonisolated public let modelContainer: ModelContainer
    nonisolated public let modelExecutor: any ModelExecutor
    let transport: any SyncTransport
    let now: @Sendable () -> Date
    /// Optional pre-send gate invoked immediately before each push batch (e.g. active GDPR consent / session guard).
    let canPush: (@Sendable ([SyncMutation]) async -> Bool)?
    /// The sync in flight, which a second `sync()` call joins.
    var running: Task<SyncOutcome, Never>?
    /// The account this engine was opened for; every read and write checks the store still belongs to it.
    nonisolated public let account: UUID
    private var faultBeforeSave: (@Sendable () throws -> Void)?

    var context: ModelContext { modelExecutor.modelContext }

    /// The models the engine stores.
    public static let models: [any PersistentModel.Type] = [
        SyncedRow.self, OutboxEntry.self, SyncCheckpoint.self, StoredNotice.self,
    ]

    /// The on-disk store of one account (the signed-in user's id), in a file of its own: another account never sees
    /// its rows or sends its outbox.
    public static func container(account: UUID) throws -> ModelContainer {
        let url = try storeURL(account)
        try FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let schema = Schema(models)
        return try ModelContainer(for: schema, configurations: ModelConfiguration(schema: schema, url: url))
    }

    /// A store that lives as long as the container, for previews and tests.
    public static func inMemoryContainer() throws -> ModelContainer {
        try ModelContainer(
            for: Schema(models),
            configurations: ModelConfiguration("Sync-\(UUID().uuidString)", isStoredInMemoryOnly: true))
    }

    /// Deletes one account's store, e.g. on sign-out or a revoked device. Release its engine and container first.
    public static func deleteStore(account: UUID) throws {
        let url = try storeURL(account)
        for suffix in ["", "-shm", "-wal"] {
            let file = URL(filePath: url.path + suffix)
            if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
        }
    }

    static func storeURL(_ account: UUID) throws -> URL {
        try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        )
        .appending(path: "Sync/\(account.uuidString.lowercased()).store")
    }

    /// `account` is the signed-in user's id. A store belongs to the first account that opens it and refuses any other
    /// (`SyncStoreError.otherAccount`), so a container handed to the wrong session can't show or send its data.
    public init(
        container: ModelContainer, account: UUID, transport: any SyncTransport,
        now: @escaping @Sendable () -> Date = Date.init,
        canPush: (@Sendable ([SyncMutation]) async -> Bool)? = nil
    ) throws {
        let context = ModelContext(container)
        // Only `write` and the sync steps save, so nothing half-staged is ever saved behind their back.
        context.autosaveEnabled = false
        try Self.claim.withLock {
            // Claimed under a process-wide lock, so two engines opening the same store can't both see it unclaimed.
            if try context.fetch(FetchDescriptor<SyncCheckpoint>()).isEmpty {
                context.insert(SyncCheckpoint(account: account))
                try context.save()
            }
            try Self.verify(context, account)
        }
        self.account = account
        modelContainer = container
        modelExecutor = DefaultSerialModelExecutor(modelContext: context)
        self.transport = transport
        self.now = now
        self.canPush = canPush
    }

    // MARK: Local changes

    /// Creates an entity offline. Its id is a client-generated UUIDv7; the create is version 1.
    @discardableResult
    public func create<E: SyncEntity>(_: E.Type, id: UUID = .v7(), _ payload: E.Payload) throws -> UUID {
        try write { try stageCreate(E.key, id: id, E.encode(payload)) }
        return id
    }

    /// Replaces the whole payload, against the local head's version.
    public func update<E: SyncEntity>(_: E.Type, id: UUID, _ payload: E.Payload) throws {
        try write { try stageUpdate(E.key, id: id, E.encode(payload)) }
    }

    /// Transforms the current payload and stages it in the same local write. An unchanged payload queues nothing.
    public func update<E: SyncEntity>(
        _: E.Type, id: UUID, applying transform: @Sendable (E.Payload) -> E.Payload
    ) throws where E.Payload: Equatable {
        try write {
            let checkpoint = try checkpoint()
            let row = try live(E.key, id)
            guard let data = row.data else { throw SyncStoreError.notFound }
            let current = try E.decode(data)
            let updated = transform(current)
            guard current != updated else { return }
            stageUpdate(row, try E.encode(updated), checkpoint)
        }
    }

    /// Changes the row's current payload in one step on this actor, so nothing that arrived meanwhile (an adopted or
    /// pulled change) is overwritten with a stale copy: `change` sees the head and returns false to leave it as is.
    /// False also when the row doesn't exist.
    @discardableResult
    public func modify<E: SyncEntity>(
        _: E.Type, id: UUID, _ change: @Sendable (inout E.Payload) -> Bool
    ) throws -> Bool {
        guard var payload = try item(E.self, id: id)?.payload, change(&payload) else { return false }
        try update(E.self, id: id, payload)
        return true
    }

    /// `modify`, then the queued mutations of `entities`, in the same actor turn: nothing (e.g. a push already in
    /// flight) can send and drain the change, or what came before it, in between. Nil when the row doesn't exist.
    public func modifyCapturing<E: SyncEntity>(
        _: E.Type, id: UUID, pending entities: Set<String>, _ change: @Sendable (inout E.Payload) -> Bool
    ) throws -> [SyncMutation]? {
        guard try item(E.self, id: id) != nil else { return nil }
        try modify(E.self, id: id, change)
        return try pendingMutations(of: entities)
    }

    public func delete<E: SyncEntity>(_: E.Type, id: UUID) throws {
        try write { try stageDelete(E.key, id: id) }
    }

    /// Undoes a delete with the payload the entity had: the user's explicit undo, never automatic.
    public func restore<E: SyncEntity>(_: E.Type, id: UUID) throws {
        try write { try stageRestore(E.key, id: id, nil) }
    }

    /// Runs one local change. What it stages (row and outbox entry) is saved together, or, on any error, not at all.
    func write(_ stage: () throws -> Void) throws {
        do {
            try stage()
            try faultBeforeSave?()
            try context.save()
        } catch {
            context.rollback()
            throw error
        }
    }

    /// Test seam: fails the next writes after their changes are staged.
    func setFaultBeforeSave(_ fault: (@Sendable () throws -> Void)?) { faultBeforeSave = fault }

    // Each stage step does every fetch that can fail (checkpoint, row) before it changes anything.

    func stageCreate(_ entity: String, id: UUID, _ data: Data) throws {
        let checkpoint = try checkpoint()
        guard try row(entity, id) == nil else { throw SyncStoreError.exists }
        let row = SyncedRow(entity: entity, entityId: id, version: 1, data: data)
        context.insert(row)
        enqueue(row, .upsert, base: nil, payload: data, checkpoint)
    }

    func stageUpdate(_ entity: String, id: UUID, _ data: Data) throws {
        let checkpoint = try checkpoint()
        let row = try live(entity, id)
        stageUpdate(row, data, checkpoint)
    }

    private func stageUpdate(_ row: SyncedRow, _ data: Data, _ checkpoint: SyncCheckpoint) {
        let base = row.version
        row.version += 1
        row.data = data
        enqueue(row, .upsert, base: base, payload: data, checkpoint)
    }

    func stageDelete(_ entity: String, id: UUID) throws {
        let checkpoint = try checkpoint()
        let row = try live(entity, id)
        let base = row.version
        row.version += 1
        row.deleted = true
        enqueue(row, .delete, base: base, payload: nil, checkpoint)
    }

    /// Restores with `data`, or with the payload the row had before its delete.
    func stageRestore(_ entity: String, id: UUID, _ data: Data?) throws {
        let checkpoint = try checkpoint()
        guard let row = try self.row(entity, id), let payload = data ?? row.data else {
            throw SyncStoreError.notFound
        }
        guard row.deleted else { throw SyncStoreError.notDeleted }
        let base = row.version
        row.version += 1
        row.deleted = false
        row.data = payload
        enqueue(row, .restore, base: base, payload: payload, checkpoint)
    }

    // MARK: Reading

    /// The live entities of a type, oldest first (UUIDv7 ids sort by creation time).
    public func items<E: SyncEntity>(_: E.Type) throws -> [SyncItem<E.Payload>] {
        try checkpoint()
        let key = E.key
        let rows = try context.fetch(FetchDescriptor<SyncedRow>(predicate: #Predicate { $0.entityKey == key }))
        let pending = Set(try outbox().map { Self.rowKey($0.entityKey, $0.entityId) })
        return rows.compactMap { item(E.self, $0, pending: pending.contains(Self.rowKey($0.entityKey, $0.entityId))) }
            .sorted { $0.id.uuidString < $1.id.uuidString }
    }

    public func item<E: SyncEntity>(_: E.Type, id: UUID) throws -> SyncItem<E.Payload>? {
        try checkpoint()
        guard let row = try self.row(E.key, id) else { return nil }
        return item(E.self, row, pending: try hasPending(row))
    }

    /// Distinguishes a live row, a confirmed deleted tombstone, and an absent/discarded row.
    public func rowState<E: SyncEntity>(_: E.Type, id: UUID) throws -> SyncRowState {
        try checkpoint()
        guard let row = try self.row(E.key, id) else { return .absent }
        return row.deleted ? .deleted : .live
    }

    /// Cancels any sync task currently in flight (e.g. on sign-out or account switch).
    public func cancelRunningSync() {
        running?.cancel()
        running = nil
    }

    /// How many changes wait to be sent.
    public func pendingCount() throws -> Int {
        try checkpoint()
        return try context.fetchCount(FetchDescriptor<OutboxEntry>())
    }

    /// Whether a row has queued changes, including a delete hidden from the live items.
    public func hasPending<E: SyncEntity>(_: E.Type, id: UUID) throws -> Bool {
        try checkpoint()
        guard let row = try row(E.key, id) else { return false }
        return try hasPending(row)
    }

    // MARK: Store helpers

    func row(_ entity: String, _ id: UUID) throws -> SyncedRow? {
        var descriptor = FetchDescriptor<SyncedRow>(
            predicate: #Predicate { $0.entityKey == entity && $0.entityId == id })
        descriptor.fetchLimit = 1
        return try context.fetch(descriptor).first
    }

    /// The outbox entries of one row, oldest first.
    func entries(of row: SyncedRow) throws -> [OutboxEntry] {
        let (entity, id) = (row.entityKey, row.entityId)
        return try context.fetch(
            FetchDescriptor<OutboxEntry>(
                predicate: #Predicate { $0.entityKey == entity && $0.entityId == id },
                sortBy: [SortDescriptor(\.sequence)]
            ))
    }

    func hasPending(_ row: SyncedRow) throws -> Bool { try !entries(of: row).isEmpty }

    /// The outbox in the order the changes were made.
    func outbox() throws -> [OutboxEntry] {
        try context.fetch(FetchDescriptor<OutboxEntry>(sortBy: [SortDescriptor(\.sequence)]))
    }

    /// The queued mutations, oldest first.
    func queuedMutations() throws -> [SyncMutation] { try outbox().compactMap(\.mutation) }

    /// The store's one checkpoint, after checking that the store belongs to this engine's account.
    @discardableResult
    func checkpoint() throws -> SyncCheckpoint { try Self.verify(context, account) }

    private static let claim = NSLock()

    /// Exactly one checkpoint, of `account`; anything else (another account's, or two claims) is refused.
    @discardableResult
    private static func verify(_ context: ModelContext, _ account: UUID) throws -> SyncCheckpoint {
        let checkpoints = try context.fetch(FetchDescriptor<SyncCheckpoint>())
        guard checkpoints.count == 1, let checkpoint = checkpoints.first, checkpoint.account == account else {
            throw SyncStoreError.otherAccount
        }
        return checkpoint
    }

    /// A row's identity: entity key and id together.
    static func rowKey(_ entity: String, _ id: UUID) -> String { "\(entity)/\(id.uuidString)" }

    /// Saves, or drops every unsaved change so a failed save leaves the store as it was.
    func save() throws {
        do { try context.save() } catch {
            context.rollback()
            throw error
        }
    }

    private func live(_ entity: String, _ id: UUID) throws -> SyncedRow {
        guard let row = try self.row(entity, id) else { throw SyncStoreError.notFound }
        guard !row.deleted else { throw SyncStoreError.deleted }
        return row
    }

    /// Stages the outbox entry for `row`'s change; cannot fail. `adopted` is another device's mutation of the same
    /// change, queued with its own id and time (`adopt`).
    func enqueue(
        _ row: SyncedRow, _ op: SyncOp, base: Int?, payload: Data?, _ checkpoint: SyncCheckpoint,
        adopted: SyncMutation? = nil
    ) {
        let mutation = SyncMutation(
            mutationId: adopted?.mutationId ?? UUID(), entity: row.entityKey, entityId: row.entityId, op: op,
            baseVersion: base, payload: payload, clientTime: adopted?.clientTime ?? now())
        context.insert(OutboxEntry(mutation, sequence: checkpoint.nextSequence))
        checkpoint.nextSequence += 1
    }

    private func item<E: SyncEntity>(_: E.Type, _ row: SyncedRow, pending: Bool) -> SyncItem<E.Payload>? {
        guard !row.deleted, let data = row.data, let payload = try? E.decode(data) else { return nil }
        return SyncItem(id: row.entityId, version: row.version, payload: payload, pending: pending)
    }
}
