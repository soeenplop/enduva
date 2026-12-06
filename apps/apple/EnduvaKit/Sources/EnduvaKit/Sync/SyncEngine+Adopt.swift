import Foundation

extension SyncEngine {
    /// Takes changes another device of this account made, as if made here (a mirrored workout's live exchange, task
    /// 2.9): each mutation that follows this store's head is applied and queued under its own mutation id, so both
    /// devices push it and the server keeps it once (ADR-0004 → Duplicates). `mutations` is the sender's whole
    /// pending chain, oldest first (`pendingMutations`): a mutation follows the head only if its base version matches
    /// and its predecessor in that chain is this row's last queued change (none for both: the base is a synced
    /// version). Versions alone can't tell two devices' concurrent edits apart. A mutation this store already has, or
    /// one that doesn't follow its head (a gap, or a concurrent change here), is skipped: the next sync converges it
    /// and reports a real conflict as usual. Returns the ids of the changed rows.
    @discardableResult
    public func adopt(_ mutations: [SyncMutation]) throws -> Set<UUID> {
        var changed = Set<UUID>()
        var predecessors: [String: UUID] = [:]
        for mutation in mutations {
            let key = Self.rowKey(mutation.entity, mutation.entityId)
            var applied = false
            try write { applied = try stageAdopted(mutation, after: predecessors[key]) }
            if applied { changed.insert(mutation.entityId) }
            predecessors[key] = mutation.mutationId
        }
        return changed
    }

    /// The queued mutations of the given entities, oldest first: what this device hands the other one.
    public func pendingMutations(of entities: Set<String>) throws -> [SyncMutation] {
        try queuedMutations().filter { entities.contains($0.entity) }
    }

    /// Stages one adopted mutation whose predecessor in the sender's chain is `predecessor`; false when it doesn't
    /// follow the local head.
    private func stageAdopted(_ mutation: SyncMutation, after predecessor: UUID?) throws -> Bool {
        let checkpoint = try checkpoint()
        let row = try self.row(mutation.entity, mutation.entityId)
        switch (mutation.op, row, mutation.baseVersion) {
        case (.upsert, nil, nil):
            guard let payload = mutation.payload else { return false }
            let row = SyncedRow(entity: mutation.entity, entityId: mutation.entityId, version: 1, data: payload)
            context.insert(row)
            enqueue(row, .upsert, base: nil, payload: payload, checkpoint, adopted: mutation)
        case (_, let row?, let base?) where row.version == base:
            guard try entries(of: row).last?.mutationId == predecessor, apply(mutation, to: row) else { return false }
            row.version = base + 1
            let payload = mutation.op == .delete ? nil : row.data
            enqueue(row, mutation.op, base: base, payload: payload, checkpoint, adopted: mutation)
        default:
            return false
        }
        return true
    }

    /// Applies an adopted change to an existing row; false when it doesn't fit the row's state.
    private func apply(_ mutation: SyncMutation, to row: SyncedRow) -> Bool {
        switch mutation.op {
        case .upsert:
            guard !row.deleted, let payload = mutation.payload else { return false }
            row.data = payload
        case .delete:
            guard !row.deleted else { return false }
            row.deleted = true
        case .restore:
            guard row.deleted, let payload = mutation.payload ?? row.data else { return false }
            (row.deleted, row.data) = (false, payload)
        }
        return true
    }
}
