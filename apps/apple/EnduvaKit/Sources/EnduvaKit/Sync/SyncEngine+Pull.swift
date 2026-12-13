import Foundation
import SwiftData
import os

public enum SyncOutcome: Sendable, Equatable {
    /// The outbox is sent and the store has every change up to now.
    case synced
    /// The API refused the session (`401`): the app signs out (`AuthModel.sessionRejected()`).
    case signedOut
    /// The pre-send consent gate stopped pushing before transmitting health data.
    case consentRequired
    /// The API can't be reached or is busy. Nothing is lost; sync again later.
    case offline
    /// The API refused a request as malformed, or the store failed. Retrying unchanged won't help.
    case failed
}

/// Only counts and outcomes: never ids, payloads or anything else from the store (health data).
private let log = Logger(subsystem: "de.enduva", category: "sync")

extension SyncEngine {
    /// Pushes the outbox, then pulls the changes since the last sync; a `410` replaces the store with a snapshot
    /// first. Calls made while a sync runs wait for it instead of starting another.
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
            try Task.checkCancellation()
            try await pull()
            log.info("sync done, \((try? self.pendingCount()) ?? 0) pending")
            return .synced
        } catch SyncPushAborted.consentRequired {
            log.notice("sync stopped: consent required")
            return .consentRequired
        } catch is CancellationError {
            log.notice("sync cancelled")
            return .signedOut
        } catch let error as SyncTransportError {
            log.notice("sync stopped: \(String(describing: error))")
            switch error {
            case .signedOut: return .signedOut
            case .unavailable: return .offline
            case .consentRequired: return .consentRequired
            case .badRequest, .cursorExpired: return .failed
            }
        } catch {
            log.error("sync store error")
            return .failed
        }
    }

    func pull() async throws {
        let features = transport.features
        if try checkpoint().features != features {
            if try checkpoint().cursor == nil {
                try checkpoint().features = features
            } else {
                // Rows pulled without a feature lack its fields, and an unchanged row never comes again by pull: a
                // diary entry pulled before `dishes` would stay without its dish link. One full resync brings them.
                log.notice("sync features changed, full resync")
                try await resync()
            }
        }
        do {
            try await pullPages()
        } catch SyncTransportError.cursorExpired {
            log.notice("cursor expired, full resync")
            try await resync()
            // A second 410 right after a snapshot fails the sync instead of looping.
            try await pullPages()
        }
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
            // Always taken, even with a lower version than known: the feed holds each row's current state, so a lower
            // version is a row recreated under the same id, never an older answer. Skipping it would move the cursor
            // past a row this device never applied.
            target = existing
        } else {
            // A Watch session can be bound before its workout is pulled. Keep the workout tombstone so it can
            // stop that session, even when the device never received the live row.
            guard !record.deleted || record.entity == WorkoutEntity.key else { return }
            target = SyncedRow(
                entity: record.entity, entityId: record.id, version: record.version, data: record.data)
            context.insert(target)
        }
        target.setServer(record)
        if !pending.contains(Self.rowKey(target.entityKey, target.entityId)) { target.resetToServer() }
    }

    /// Full resync after `410`: fetches every snapshot page, then replaces the server state of the whole store in one
    /// save and continues pulling from the snapshot's cursor. The outbox stays as it is, each mutation with its op and
    /// base version: an update stays an update, and one whose row is gone now is answered `gone` by the push.
    private func resync() async throws {
        var records: [SyncRecord] = []
        var page: String?
        var cursor: String?
        repeat {
            let next = try await transport.snapshot(page: page)
            records += next.records
            (page, cursor) = (next.nextPage, next.cursor)
        } while page != nil
        guard let cursor else { throw SyncTransportError.unavailable }

        var server = Dictionary(records.map { (Self.rowKey($0.entity, $0.id), $0) }) { _, last in last }
        let pending = try pendingRows()
        for row in try context.fetch(FetchDescriptor<SyncedRow>()) {
            let key = Self.rowKey(row.entityKey, row.entityId)
            if let record = server.removeValue(forKey: key) {
                row.setServer(record)
            } else if row.deleted && !pending.contains(key) {
                // A local tombstone. The snapshot has live rows only, but the server may still hold it, and its
                // payload is the user's undo: kept as it is. A restore after its purge is answered `gone`.
                continue
            } else {
                // Not live up to the watermark: deleted, purged or never there. A newer write arrives by pull.
                row.serverVersion = nil
                row.serverDeleted = false
            }
            guard !pending.contains(key) else { continue }
            if row.serverVersion == nil { context.delete(row) } else { row.resetToServer() }
        }
        for record in server.values {
            let row = SyncedRow(entity: record.entity, entityId: record.id, version: record.version, data: record.data)
            row.setServer(record)
            context.insert(row)
        }
        try checkpoint().cursor = cursor
        try checkpoint().features = transport.features
        try save()
        log.info("resync replaced the store with \(records.count) rows")
    }

    private func pendingRows() throws -> Set<String> {
        Set(try outbox().map { Self.rowKey($0.entityKey, $0.entityId) })
    }

}
