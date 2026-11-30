import Foundation
import SwiftData
import os

public enum SyncOutcome: Sendable, Equatable {
    /// The outbox is sent and the store has every change up to now.
    case synced
    /// The API refused the session (`401`): the app signs out (`AuthModel.sessionRejected()`).
    case signedOut
    /// The API can't be reached or is busy. Nothing is lost; sync again later.
    case offline
    /// The API refused a request as malformed, or the store failed. Retrying unchanged won't help.
    case failed
}

/// Only counts and outcomes: never ids, payloads or anything else from the store (health data).
private let log = Logger(subsystem: "de.enduva", category: "sync")

extension SyncEngine {
    /// Pushes the outbox, then pulls the changes since the last sync. Calls made while a sync runs wait for it instead of starting another.
    public func sync() async -> SyncOutcome {
        if let running { return await running.value }
        let task = Task { await self.run() }
        running = task
        let outcome = await task.value
        running = nil
        return outcome
    }

    private func run() async -> SyncOutcome {
        do {
            try await push()
            try await pull()
            log.info("sync done, \((try? self.pendingCount()) ?? 0) pending")
            return .synced
        } catch let error as SyncTransportError {
            log.notice("sync stopped: \(String(describing: error))")
            switch error {
            case .signedOut: return .signedOut
            case .unavailable: return .offline
            case .badRequest, .cursorExpired: return .failed
            }
        } catch {
            log.error("sync store error")
            return .failed
        }
    }

    func pull() async throws {
        try await pullPages()
    }

    private func pullPages() async throws {
        while true {
            let page = try await transport.pull(cursor: try checkpoint().cursor, limit: SyncTransportLimits.pullPage)
            let pending = try pendingRows()
            for record in page.changes { try take(record, pending: pending) }
            try checkpoint().cursor = page.cursor
            try save()
            guard page.hasMore else { return }
        }
    }

    /// Takes a server row as the server state. The head follows it unless local changes wait: those are resolved by
    /// the push (applied, or a conflict notice).
    private func take(_ record: SyncRecord, pending: Set<String>) throws {
        let target: SyncedRow
        if let existing = try row(record.entity, record.id) {
            // Older than what a push result already told us.
            if let known = existing.serverVersion, record.version < known { return }
            target = existing
        } else {
            // A tombstone of a row this device never had: nothing to keep.
            guard !record.deleted else { return }
            target = SyncedRow(
                entity: record.entity, entityId: record.id, version: record.version, data: record.data)
            context.insert(target)
        }
        target.setServer(record)
        if !pending.contains(Self.key(target.entityKey, target.entityId)) { target.resetToServer() }
    }

    private func pendingRows() throws -> Set<String> {
        Set(try outbox().map { Self.key($0.entityKey, $0.entityId) })
    }

    private static func key(_ entity: String, _ id: UUID) -> String { "\(entity)/\(id.uuidString)" }
}
