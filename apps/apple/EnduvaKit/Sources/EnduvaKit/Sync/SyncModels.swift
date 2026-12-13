import Foundation
import SwiftData

// The engine's SwiftData store. Every synced entity is kept in the same generic tables, so an entity type plugs in
// with a wire key and a payload type (`SyncEntity`) and needs no change to the engine or the schema.

/// One synced row: the local head the app shows (server state plus unsent changes) and the last server state.
@Model final class SyncedRow {
    #Unique<SyncedRow>([\.entityKey, \.entityId])
    #Index<SyncedRow>([\.entityKey])

    var entityKey: String
    var entityId: UUID
    /// The local head. Its version is predicted: every queued change is `baseVersion + 1` (ADR-0004).
    var version: Int
    var deleted: Bool
    /// The entity's JSON payload. Kept on a local delete, so an undo can send it with `restore`.
    var data: Data?
    /// The last server state this device saw. No version: the server has no row as far as this device knows.
    var serverVersion: Int?
    var serverDeleted: Bool
    var serverData: Data?

    init(entity: String, entityId: UUID, version: Int, data: Data?) {
        entityKey = entity
        self.entityId = entityId
        self.version = version
        self.deleted = false
        self.data = data
        self.serverVersion = nil
        self.serverDeleted = false
        self.serverData = nil
    }

    /// Takes `record` as the server state.
    func setServer(_ record: SyncRecord) {
        serverVersion = record.version
        serverDeleted = record.deleted
        // A tombstone comes without data; the last known payload stays for an undo.
        if let data = record.data { serverData = data }
    }

    /// Drops the local changes: the head becomes the server state.
    func resetToServer() {
        version = serverVersion ?? 0
        deleted = serverDeleted
        data = serverData
    }
}

/// One queued mutation. `sequence` keeps the order they were made in.
@Model final class OutboxEntry {
    #Unique<OutboxEntry>([\.mutationId])
    #Index<OutboxEntry>([\.sequence], [\.entityId])

    var mutationId: UUID
    var sequence: Int
    var entityKey: String
    var entityId: UUID
    var op: String
    var baseVersion: Int?
    var payload: Data?
    var clientTime: Date

    init(_ mutation: SyncMutation, sequence: Int) {
        mutationId = mutation.mutationId
        self.sequence = sequence
        entityKey = mutation.entity
        entityId = mutation.entityId
        op = mutation.op.rawValue
        baseVersion = mutation.baseVersion
        payload = mutation.payload
        clientTime = mutation.clientTime
    }

    var mutation: SyncMutation? {
        SyncOp(rawValue: op).map {
            SyncMutation(
                mutationId: mutationId, entity: entityKey, entityId: entityId, op: $0, baseVersion: baseVersion,
                payload: payload, clientTime: clientTime)
        }
    }
}

/// The engine's own state; one row.
@Model final class SyncCheckpoint {
    /// The account the store belongs to.
    var account: UUID
    /// Where the next pull continues. Nil: from the start of the feed.
    var cursor: String?
    var nextSequence: Int
    /// The transport's features the store was last pulled with. Nil: a store from before features, or a fresh one.
    var features: String?

    init(account: UUID) {
        self.account = account
        cursor = nil
        nextSequence = 0
    }
}
