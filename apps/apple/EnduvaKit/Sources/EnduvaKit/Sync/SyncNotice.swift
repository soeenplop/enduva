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

    /// Applies the user's version on top of the current server state and dismisses the notice: an update if the row
    /// is live, a new row (new id) with that payload if it is gone or deleted, a delete if the lost change was one.
    /// Returns the id of the row it changed.
    @discardableResult
    public func reapply(_ notice: SyncNotice) throws -> UUID? {
        let row = try self.row(notice.entity, notice.entityId)
        let live = row.map { !$0.deleted } ?? false
        var changed: UUID?
        switch (notice.localData, live) {
        case (let data?, true):
            try write { try stageUpdate(notice.entity, id: notice.entityId, data) }
            changed = notice.entityId
        case (let data?, false):
            let id = UUID.v7(now: now())
            try write { try stageCreate(notice.entity, id: id, data) }
            changed = id
        case (nil, true):
            try write { try stageDelete(notice.entity, id: notice.entityId) }
            changed = notice.entityId
        case (nil, false):
            break
        }
        try dismiss(notice)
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
