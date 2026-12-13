import Foundation

/// One create of `SyncEngine.create(_:)`, which saves several together.
public struct SyncCreation: Sendable {
    let entity: String
    let id: UUID
    let data: Data

    public init<E: SyncEntity>(_: E.Type, id: UUID, _ payload: E.Payload) throws {
        entity = E.key
        self.id = id
        data = try E.encode(payload)
    }
}

extension SyncEngine {
    /// Creates several entities in one local write: all of them are saved and queued, in order, or none is.
    public func create(_ creations: [SyncCreation]) throws {
        try write {
            for creation in creations { try stageCreate(creation.entity, id: creation.id, creation.data) }
        }
    }
}
