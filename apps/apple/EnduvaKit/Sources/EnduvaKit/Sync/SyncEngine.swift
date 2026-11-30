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
}

public enum SyncStoreError: Error, Equatable {
    case exists
    case notFound
    /// Changed only through `restore` while deleted.
    case deleted
    case notDeleted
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
    /// The sync in flight, which a second `sync()` call joins.
    var running: Task<SyncOutcome, Never>?

    var context: ModelContext { modelExecutor.modelContext }

    /// The models the engine stores, for a container shared with other models.
    public static let models: [any PersistentModel.Type] = [
        SyncedRow.self, OutboxEntry.self, SyncCheckpoint.self, StoredNotice.self,
    ]

    /// A container with only the engine's models: on disk by default, in memory for previews and tests.
    public static func container(inMemory: Bool = false) throws -> ModelContainer {
        let name = inMemory ? "Sync-\(UUID().uuidString)" : "Sync"
        return try ModelContainer(
            for: Schema(models), configurations: ModelConfiguration(name, isStoredInMemoryOnly: inMemory))
    }

    public init(
        container: ModelContainer, transport: any SyncTransport, now: @escaping @Sendable () -> Date = Date.init
    ) {
        modelContainer = container
        modelExecutor = DefaultSerialModelExecutor(modelContext: ModelContext(container))
        self.transport = transport
        self.now = now
    }

    // MARK: Local changes

    /// Creates an entity offline. Its id is a client-generated UUIDv7; the create is version 1.
    @discardableResult
    public func create<E: SyncEntity>(_: E.Type, id: UUID = .v7(), _ payload: E.Payload) throws -> UUID {
        try create(E.key, id: id, E.encode(payload))
    }

    /// Replaces the whole payload, against the local head's version.
    public func update<E: SyncEntity>(_: E.Type, id: UUID, _ payload: E.Payload) throws {
        try update(E.key, id: id, E.encode(payload))
    }

    public func delete<E: SyncEntity>(_: E.Type, id: UUID) throws {
        try delete(E.key, id: id)
    }

    @discardableResult
    func create(_ entity: String, id: UUID, _ data: Data) throws -> UUID {
        guard try row(entity, id) == nil else { throw SyncStoreError.exists }
        let row = SyncedRow(entity: entity, entityId: id, version: 1, data: data)
        context.insert(row)
        try commit(row, .upsert, base: nil, payload: data)
        return id
    }

    func update(_ entity: String, id: UUID, _ data: Data) throws {
        let row = try live(entity, id)
        let base = row.version
        row.version += 1
        row.data = data
        try commit(row, .upsert, base: base, payload: data)
    }

    func delete(_ entity: String, id: UUID) throws {
        let row = try live(entity, id)
        let base = row.version
        row.version += 1
        row.deleted = true
        try commit(row, .delete, base: base, payload: nil)
    }

    /// Undoes a delete with the payload the entity had: the user's explicit undo, never automatic.
    public func restore<E: SyncEntity>(_: E.Type, id: UUID) throws {
        guard let row = try self.row(E.key, id), let data = row.data else { throw SyncStoreError.notFound }
        guard row.deleted else { throw SyncStoreError.notDeleted }
        let base = row.version
        row.version += 1
        row.deleted = false
        try commit(row, .restore, base: base, payload: data)
    }

    // MARK: Reading

    /// The live entities of a type, oldest first (UUIDv7 ids sort by creation time).
    public func items<E: SyncEntity>(_: E.Type) throws -> [SyncItem<E.Payload>] {
        let key = E.key
        let rows = try context.fetch(FetchDescriptor<SyncedRow>(predicate: #Predicate { $0.entityKey == key }))
        let pending = Set(try context.fetch(FetchDescriptor<OutboxEntry>()).map(\.entityId))
        return rows.compactMap { item(E.self, $0, pending: pending.contains($0.entityId)) }
            .sorted { $0.id.uuidString < $1.id.uuidString }
    }

    public func item<E: SyncEntity>(_: E.Type, id: UUID) throws -> SyncItem<E.Payload>? {
        guard let row = try self.row(E.key, id) else { return nil }
        return item(E.self, row, pending: try hasPending(row))
    }

    /// How many changes wait to be sent.
    public func pendingCount() throws -> Int {
        try context.fetchCount(FetchDescriptor<OutboxEntry>())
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

    func checkpoint() throws -> SyncCheckpoint {
        if let checkpoint = try context.fetch(FetchDescriptor<SyncCheckpoint>()).first { return checkpoint }
        let checkpoint = SyncCheckpoint()
        context.insert(checkpoint)
        return checkpoint
    }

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

    /// Queues the mutation for `row`'s change and saves both together.
    private func commit(_ row: SyncedRow, _ op: SyncOp, base: Int?, payload: Data?) throws {
        let checkpoint = try checkpoint()
        let mutation = SyncMutation(
            mutationId: UUID(), entity: row.entityKey, entityId: row.entityId, op: op, baseVersion: base,
            payload: payload, clientTime: now())
        context.insert(OutboxEntry(mutation, sequence: checkpoint.nextSequence))
        checkpoint.nextSequence += 1
        try save()
    }

    private func item<E: SyncEntity>(_: E.Type, _ row: SyncedRow, pending: Bool) -> SyncItem<E.Payload>? {
        guard !row.deleted, let data = row.data, let payload = try? E.decode(data) else { return nil }
        return SyncItem(id: row.entityId, version: row.version, payload: payload, pending: pending)
    }
}
