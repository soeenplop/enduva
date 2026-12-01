import Foundation
import SwiftData

/// A local change the server didn't take. The server state is kept (no silent overwrite, 02-architecture); the
/// notice holds the user's version so the UI can show "changed on another device" and offer to apply it again.
public struct SyncNotice: Sendable, Identifiable, Equatable {
    public enum Kind: Sendable, Equatable {
        /// The row changed elsewhere first, or was deleted there (delete wins).
        case conflict
        /// The row no longer exists on the server: never created, or its tombstone was purged.
        case gone
        /// The server refused the change; `reason` is its code, e.g. `consent_required`.
        case rejected(reason: String)
        /// Older than the 90-day retention window, so it was dropped unsent (ADR-0004, known gaps).
        case expired
    }

    public let id: UUID
    public let entity: String
    public let entityId: UUID
    public let kind: Kind
    /// The user's last local payload, nil if their change was a delete.
    public let localData: Data?
    public let createdAt: Date

    /// The user's version as `E`'s payload.
    public func payload<E: SyncEntity>(as _: E.Type) -> E.Payload? {
        guard entity == E.key, let localData else { return nil }
        return try? E.decode(localData)
    }
}

@Model final class StoredNotice {
    #Unique<StoredNotice>([\.id])

    var id: UUID
    var entityKey: String
    var entityId: UUID
    var kind: String
    var reason: String?
    var localData: Data?
    var createdAt: Date

    init(_ notice: SyncNotice) {
        id = notice.id
        entityKey = notice.entity
        entityId = notice.entityId
        localData = notice.localData
        createdAt = notice.createdAt
        switch notice.kind {
        case .conflict: kind = "conflict"
        case .gone: kind = "gone"
        case .rejected(let reason):
            kind = "rejected"
            self.reason = reason
        case .expired: kind = "expired"
        }
    }

    var notice: SyncNotice {
        let kind: SyncNotice.Kind =
            switch self.kind {
            case "gone": .gone
            case "rejected": .rejected(reason: reason ?? "")
            case "expired": .expired
            default: .conflict
            }
        return SyncNotice(
            id: id, entity: entityKey, entityId: entityId, kind: kind, localData: localData, createdAt: createdAt)
    }
}

extension SyncEngine {
    /// The notices the user hasn't dismissed yet, oldest first.
    public func notices() throws -> [SyncNotice] {
        try context.fetch(FetchDescriptor<StoredNotice>(sortBy: [SortDescriptor(\.createdAt)])).map(\.notice)
    }

    public func dismiss(_ notice: SyncNotice) throws {
        let id = notice.id
        try context.delete(model: StoredNotice.self, where: #Predicate { $0.id == id })
        try save()
    }

    /// Applies the user's version on top of the current server state and consumes the notice in the same save: an
    /// update of the live row, a restore of its tombstone (the explicit undo), or the lost delete. If the server has
    /// no row any more (purged, or a create it refused), the payload becomes a **new** row with a new id: a purged id
    /// is never reused, because its versions would start again at 1 and a stale change from another device could
    /// match them. Returns the id of the row it changed, or nil if there was nothing to apply. A notice already
    /// consumed throws `SyncStoreError.notFound`, so a second call changes nothing.
    @discardableResult
    public func reapply(_ notice: SyncNotice) throws -> UUID? {
        let id = notice.id
        var changed: UUID?
        try write {
            var descriptor = FetchDescriptor<StoredNotice>(predicate: #Predicate { $0.id == id })
            descriptor.fetchLimit = 1
            guard let stored = try context.fetch(descriptor).first else { throw SyncStoreError.notFound }
            let (entity, entityId) = (notice.entity, notice.entityId)
            let row = try self.row(entity, entityId)
            switch (notice.localData, row) {
            case (let data?, let row?) where !row.deleted:
                try stageUpdate(entity, id: entityId, data)
                changed = entityId
            case (let data?, .some):
                try stageRestore(entity, id: entityId, data)
                changed = entityId
            case (let data?, nil):
                let fresh = UUID.v7(now: now())
                try stageCreate(entity, id: fresh, data)
                changed = fresh
            case (nil, let row?) where !row.deleted:
                try stageDelete(entity, id: entityId)
                changed = entityId
            case (nil, _):
                break
            }
            context.delete(stored)
        }
        return changed
    }

    /// Records a notice for `row`'s unsent changes; saved with the caller's next save.
    func addNotice(_ kind: SyncNotice.Kind, for row: SyncedRow, localData: Data?) {
        context.insert(
            StoredNotice(
                SyncNotice(
                    id: UUID(), entity: row.entityKey, entityId: row.entityId, kind: kind, localData: localData,
                    createdAt: now())))
    }
}
