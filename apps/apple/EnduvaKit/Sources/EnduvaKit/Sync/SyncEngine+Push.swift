import Foundation
import SwiftData

enum SyncPushAborted: Error, Equatable {
    case consentRequired
}

extension SyncEngine {
    /// Tombstones and delivery logs are purged after 90 days (ADR-0004); an older unsent change could re-create a
    /// row that was already deleted and purged, so it is dropped instead of sent.
    static let retention: TimeInterval = 90 * 24 * 60 * 60
    /// Conservative per-mutation JSON envelope overhead (keys, UUIDs, timestamp, op, baseVersion).
    private static let mutationEnvelopeBytes = 256

    /// Sends the outbox in batches, oldest first, until it is empty. Each result is saved on its own, so an
    /// interrupted push resumes where it stopped; a resent mutation is answered from the server's log.
    func push() async throws {
        while true {
            try Task.checkCancellation()
            // Checked right before every batch: an expired change is never sent.
            try dropExpired()
            let batch = try nextBatch()
            guard !batch.isEmpty else { return }
            if let canPush, !(await canPush(batch)) {
                throw SyncPushAborted.consentRequired
            }
            try Task.checkCancellation()
            // The client's send gate re-checks this batch right before the request leaves (`HealthDataSendGate`).
            let results = try await HealthDataSendGate.$pushingBatch.withValue(batch) {
                try await transport.push(batch)
            }
            // A server that answers none of them would loop forever.
            guard try apply(results) > 0 else { throw SyncTransportError.unavailable }
        }
    }

    /// The oldest queued mutation of each row, bounded by both count (`pushBatch`) and encoded byte size
    /// (`pushMaxBytes`, ADR-0003) so lap-heavy activities never exceed the API's 1 MiB request limit.
    private func nextBatch() throws -> [SyncMutation] {
        var rows = Set<String>()
        var batch: [SyncMutation] = []
        var totalBytes = 32
        for entry in try outbox() where rows.insert(Self.rowKey(entry.entityKey, entry.entityId)).inserted {
            guard let mutation = entry.mutation else { continue }
            let estimatedBytes =
                Self.mutationEnvelopeBytes + mutation.entity.utf8.count + (mutation.payload?.count ?? 0)
            if !batch.isEmpty && totalBytes + estimatedBytes > SyncTransportLimits.pushMaxBytes {
                break
            }
            batch.append(mutation)
            totalBytes += estimatedBytes
            if batch.count == SyncTransportLimits.pushBatch { break }
        }
        return batch
    }

    /// Applies the results and returns how many matched a queued mutation.
    private func apply(_ results: [SyncResult]) throws -> Int {
        var handled = 0
        for result in results {
            // Missing: dropped with an earlier conflict of the same row in this batch.
            guard let entry = try entry(result.mutationId) else { continue }
            handled += 1
            guard let row = try self.row(entry.entityKey, entry.entityId) else {
                context.delete(entry)
                try save()
                continue
            }
            switch result.status {
            case .applied:
                applied(entry, result, row)
            case .conflict:
                if let record = result.record { row.setServer(record) }
                // Nothing to tell only if the server already is what the user's last change wanted: deleted. A queued
                // restore after the delete still wants the row back, so it gets a notice.
                let settled = row.deleted && row.serverDeleted
                try discardChanges(of: row, notice: settled ? nil : .conflict)
            case .gone:
                row.serverVersion = nil
                try discardChanges(of: row, notice: row.deleted ? nil : .gone)
            case .rejected(let reason):
                try discardChanges(of: row, notice: .rejected(reason: reason))
            }
            try save()
        }
        return handled
    }

    private func applied(_ entry: OutboxEntry, _ result: SyncResult, _ row: SyncedRow) {
        if let record = result.record {
            row.setServer(record)
        } else if let version = result.version {
            row.setServer(
                SyncRecord(
                    entity: row.entityKey, id: row.entityId, version: version,
                    deleted: entry.op == SyncOp.delete.rawValue, data: entry.payload))
        }
        let sequence = entry.sequence
        context.delete(entry)
        // Later changes keep the local head; without any, it is exactly the server state.
        let later = (try? entries(of: row).contains { $0.sequence > sequence }) ?? true
        if !later { row.resetToServer() }
    }

    /// Gives up on the row's queued changes: they were built on a state the server doesn't have. The head returns to
    /// the server state (or the row goes, if the server has none) and the user gets a notice with their version.
    func discardChanges(of row: SyncedRow, notice kind: SyncNotice.Kind?) throws {
        if let kind { addNotice(kind, for: row, localData: row.deleted ? nil : row.data) }
        for entry in try entries(of: row) { context.delete(entry) }
        if row.serverVersion == nil {
            context.delete(row)
        } else {
            row.resetToServer()
        }
    }

    private func dropExpired() throws {
        let cutoff = now().addingTimeInterval(-Self.retention)
        let expired = try context.fetch(FetchDescriptor<OutboxEntry>(predicate: #Predicate { $0.clientTime < cutoff }))
        var seen = Set<String>()
        for entry in expired where seen.insert(Self.rowKey(entry.entityKey, entry.entityId)).inserted {
            if let row = try self.row(entry.entityKey, entry.entityId) {
                try discardChanges(of: row, notice: .expired)
            } else {
                context.delete(entry)
            }
        }
        if !expired.isEmpty { try save() }
    }

    private func entry(_ mutationId: UUID) throws -> OutboxEntry? {
        var descriptor = FetchDescriptor<OutboxEntry>(predicate: #Predicate { $0.mutationId == mutationId })
        descriptor.fetchLimit = 1
        return try context.fetch(descriptor).first
    }
}
