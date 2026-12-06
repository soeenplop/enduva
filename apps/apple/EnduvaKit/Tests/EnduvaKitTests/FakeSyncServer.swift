import Foundation

@testable import EnduvaKit

/// An in-memory sync API with the server rules of ADR-0004: predictable versions, delete wins, restore only with the
/// tombstone's version, a delivery log answering duplicates, a commit-ordered feed, purge with a 410 watermark and a
/// paginated snapshot. Several engines can share one, like a user's devices.
actor FakeSyncServer: SyncTransport {
    struct Key: Hashable, Comparable {
        let entity: String
        let id: UUID
        static func < (lhs: Key, rhs: Key) -> Bool { (lhs.entity, lhs.id.uuidString) < (rhs.entity, rhs.id.uuidString) }
    }
    struct Row {
        var version: Int
        var deleted: Bool
        var data: Data?
        var seq: Int
    }

    private(set) var rows: [Key: Row] = [:]
    /// One delivery log entry: the stored result of a mutation id.
    struct Logged {
        let key: Key
        let status: SyncResult.Status
        let version: Int?
    }

    private var log: [UUID: Logged] = [:]
    private var seq = 0
    private var purgedSeq = 0
    /// Every push the server got, duplicates included.
    private(set) var pushes: [[SyncResult]] = []
    var offline = false
    /// Applies the next push, then fails as if the answer got lost.
    var loseNextReply = false
    /// Rows per snapshot page, small so tests page.
    let snapshotPage = 2

    func setOffline(_ value: Bool) { offline = value }

    /// Set: the next push waits, before it applies anything, until `releasePush()` (a push in flight).
    private var holdsPush = false
    private var heldPush: CheckedContinuation<Void, Never>?
    func holdNextPush() { holdsPush = true }
    func untilPushHeld() async { while heldPush == nil { await Task.yield() } }
    func releasePush() {
        heldPush?.resume()
        heldPush = nil
    }
    func loseNextPushReply() { loseNextReply = true }

    /// The live rows' payload texts, as the server holds them.
    func texts() -> [UUID: String] {
        rows.filter { !$0.value.deleted }.reduce(into: [:]) { texts, row in
            texts[row.key.id] = row.value.data.flatMap { try? JSONDecoder().decode(Note.Payload.self, from: $0) }?.text
        }
    }
    func row(_ id: UUID) -> Row? { rows[Key(entity: Note.key, id: id)] }

    /// Removes every tombstone and raises the purge watermark, like the 90-day purge job.
    func purge() {
        for (key, row) in rows where row.deleted {
            purgedSeq = max(purgedSeq, row.seq)
            rows[key] = nil
        }
    }

    func push(_ mutations: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult] {
        guard !offline else { throw .unavailable }
        if holdsPush {
            holdsPush = false
            await withCheckedContinuation { heldPush = $0 }
        }
        seq += 1
        let results = mutations.map(apply)
        pushes.append(results)
        if loseNextReply {
            loseNextReply = false
            throw .unavailable
        }
        return results
    }

    func pull(cursor: String?, limit _: Int) async throws(SyncTransportError) -> SyncChanges {
        guard !offline else { throw .unavailable }
        let after = cursor.flatMap(Int.init) ?? 0
        if cursor != nil, after < purgedSeq { throw .cursorExpired }
        let changes = rows.filter { $0.value.seq > after }.sorted { ($0.value.seq, $0.key) < ($1.value.seq, $1.key) }
        return SyncChanges(
            changes: changes.map(record), cursor: String(changes.last?.value.seq ?? after), hasMore: false)
    }

    /// A write another device makes while the next snapshot is being paged, after its first page.
    private var writeDuringSnapshot: SyncMutation?
    func writeDuringNextSnapshot(_ mutation: SyncMutation) { writeDuringSnapshot = mutation }

    /// Pages by `(entity, id)` like the API: the page token carries the watermark `W` read with the first page and
    /// the last key returned, and every page holds only live rows with `seq <= W` after that key. A row written later
    /// arrives by the pull from `W`; a row leaving the set between pages can't shift the next page.
    func snapshot(page: String?) async throws(SyncTransportError) -> SyncSnapshotPage {
        guard !offline else { throw .unavailable }
        let token = page?.split(separator: "|").map(String.init)
        let watermark = token.flatMap { Int($0[0]) } ?? seq
        let after = token.flatMap { parts in UUID(uuidString: parts[2]).map { Key(entity: parts[1], id: $0) } }
        let live = rows.filter { row in
            !row.value.deleted && row.value.seq <= watermark && after.map { $0 < row.key } ?? true
        }
        .sorted { $0.key < $1.key }
        let records = live.prefix(snapshotPage)
        let last = records.count == live.count
        if let mutation = writeDuringSnapshot {
            writeDuringSnapshot = nil
            seq += 1
            pushes.append([apply(mutation)])
        }
        let next = records.last.map { "\(watermark)|\($0.key.entity)|\($0.key.id.uuidString)" }
        return SyncSnapshotPage(
            records: records.map(record), nextPage: last ? nil : next, cursor: last ? String(watermark) : nil)
    }

    private func apply(_ mutation: SyncMutation) -> SyncResult {
        let key = Key(entity: mutation.entity, id: mutation.entityId)
        if let logged = log[mutation.mutationId] {
            let record =
                logged.status == .applied || logged.status == .conflict
                ? rows[logged.key].map { record(logged.key, $0) } : nil
            return SyncResult(
                mutationId: mutation.mutationId, status: logged.status, duplicate: true, version: logged.version,
                record: record)
        }
        let status = outcome(mutation, key)
        log[mutation.mutationId] = Logged(key: key, status: status, version: rows[key]?.version)
        let record = status == .applied || status == .conflict ? rows[key].map { record(key, $0) } : nil
        return SyncResult(mutationId: mutation.mutationId, status: status, version: record?.version, record: record)
    }

    private func outcome(_ mutation: SyncMutation, _ key: Key) -> SyncResult.Status {
        if mutation.payload.flatMap({ try? JSONDecoder().decode(Note.Payload.self, from: $0) })?.text == "invalid" {
            return .rejected(reason: "invalid_payload")
        }
        guard let base = mutation.baseVersion else {
            guard rows[key] == nil else { return .conflict }
            rows[key] = Row(version: 1, deleted: false, data: mutation.payload, seq: seq)
            return .applied
        }
        guard var row = rows[key] else { return .gone }
        let fits =
            switch mutation.op {
            case .upsert, .delete: !row.deleted && row.version == base
            case .restore: row.deleted && row.version == base
            }
        guard fits else { return .conflict }
        row.version += 1
        row.seq = seq
        row.deleted = mutation.op == .delete
        if mutation.op != .delete { row.data = mutation.payload }
        rows[key] = row
        return .applied
    }

    private func record(_ key: Key, _ row: Row) -> SyncRecord {
        SyncRecord(
            entity: key.entity, id: key.id, version: row.version, deleted: row.deleted,
            data: row.deleted ? nil : row.data)
    }

    private func record(_ entry: (key: Key, value: Row)) -> SyncRecord { record(entry.key, entry.value) }
}
