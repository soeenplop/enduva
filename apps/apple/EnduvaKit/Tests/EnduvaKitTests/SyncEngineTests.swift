import Foundation
import Testing

@testable import EnduvaKit

/// A clock tests can move.
final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var date = Date(timeIntervalSince1970: 1_800_000_000)
    var now: Date { lock.withLock { date } }
    func advance(days: Double) { lock.withLock { date += days * 24 * 60 * 60 } }
}

func device(_ server: any SyncTransport, clock: TestClock = TestClock()) throws -> SyncEngine {
    try SyncEngine(
        container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { clock.now })
}

/// A second test-only entity, to show rows are identified by entity key and id together.
enum Memo: SyncEntity {
    typealias Payload = Note.Payload
    static let key = "memo"
}

/// Moves the clock on after every push, like a slow push loop crossing the retention cutoff.
struct SlowTransport: SyncTransport {
    let server: FakeSyncServer
    let clock: TestClock
    let days: Double

    func push(_ mutations: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult] {
        defer { clock.advance(days: days) }
        return try await server.push(mutations)
    }
    func pull(cursor: String?, limit: Int) async throws(SyncTransportError) -> SyncChanges {
        try await server.pull(cursor: cursor, limit: limit)
    }
    func snapshot(page: String?) async throws(SyncTransportError) -> SyncSnapshotPage {
        try await server.snapshot(page: page)
    }
}

/// The local items' texts, to compare with the server's.
func texts(_ engine: SyncEngine) async throws -> [UUID: String] {
    Dictionary(uniqueKeysWithValues: try await engine.items(Note.self).map { ($0.id, $0.payload.text) })
}

/// Push and its results: idempotent delivery, chained versions and the conflict policy.
@Suite struct SyncPushTests {
    let server = FakeSyncServer()

    @Test func offlineChangesReachTheServerOnReconnect() async throws {
        let phone = try device(server)
        await server.setOffline(true)
        let kept = try await phone.create(Note.self, note("a"))
        let removed = try await phone.create(Note.self, note("x"))
        try await phone.update(Note.self, id: kept, note("b"))
        try await phone.delete(Note.self, id: removed)
        #expect(await phone.sync() == .offline)
        #expect(try await phone.pendingCount() == 4)

        await server.setOffline(false)
        #expect(await phone.sync() == .synced)
        #expect(await server.texts() == [kept: "b"])
        #expect(try await texts(phone) == [kept: "b"])
        #expect(await server.row(removed)?.deleted == true)
        #expect(await server.row(removed)?.version == 2)
        let item = try #require(try await phone.item(Note.self, id: kept))
        #expect(item.version == 2)
        #expect(!item.pending)
        #expect(try await phone.pendingCount() == 0)
        #expect(try await phone.notices().isEmpty)
    }

    @Test func createEditDeleteBeforeTheFirstSyncEndsAsATombstone() async throws {
        let phone = try device(server)
        let id = try await phone.create(Note.self, note("a"))
        try await phone.update(Note.self, id: id, note("b"))
        try await phone.delete(Note.self, id: id)
        #expect(await phone.sync() == .synced)
        #expect(await server.row(id)?.deleted == true)
        #expect(await server.row(id)?.version == 3)
        #expect(try await phone.items(Note.self).isEmpty)
        #expect(try await phone.notices().isEmpty)
    }

    @Test func aLostReplyIsResentAndAppliedOnce() async throws {
        let phone = try device(server)
        let id = try await phone.create(Note.self, note("a"))
        try await phone.update(Note.self, id: id, note("b"))
        await server.loseNextPushReply()
        #expect(await phone.sync() == .offline)
        #expect(await phone.sync() == .synced)
        let pushes = await server.pushes
        #expect(pushes.count == 3 && pushes[1].allSatisfy { $0.duplicate && $0.status == .applied })
        #expect(await server.row(id)?.version == 2)
        #expect(await server.texts() == [id: "b"])
        #expect(try await phone.item(Note.self, id: id)?.version == 2)
        #expect(try await phone.notices().isEmpty)
    }

    @Test func aStaleEditKeepsTheServerStateAndTellsTheUser() async throws {
        let (phone, watch) = (try device(server), try device(server))
        let id = try await phone.create(Note.self, note("a"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        try await phone.update(Note.self, id: id, note("phone"))
        #expect(await phone.sync() == .synced)
        try await watch.update(Note.self, id: id, note("watch"))
        try await watch.update(Note.self, id: id, note("watch 2"))
        #expect(await watch.sync() == .synced)

        #expect(try await texts(watch) == [id: "phone"])
        #expect(try await server.texts() == [id: "phone"])
        let notice = try #require(try await watch.notices().first)
        #expect(notice.kind == .conflict && notice.entityId == id && notice.payload(as: Note.self) == note("watch 2"))
        #expect(try await watch.notices().count == 1)
        #expect(try await watch.pendingCount() == 0)

        // The user applies their version again, on top of the other device's.
        #expect(try await watch.reapply(notice) == id)
        #expect(await watch.sync() == .synced)
        #expect(await phone.sync() == .synced)
        #expect(await server.texts() == [id: "watch 2"])
        #expect(await server.row(id)?.version == 3)
        #expect(try await texts(phone) == [id: "watch 2"])
        #expect(try await watch.notices().isEmpty)
    }

    @Test func aDeleteWinsOverAnEditElsewhere() async throws {
        let (phone, watch) = (try device(server), try device(server))
        let id = try await phone.create(Note.self, note("a"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        try await phone.delete(Note.self, id: id)
        try await watch.update(Note.self, id: id, note("late edit"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        #expect(await server.row(id)?.deleted == true)
        #expect(try await watch.items(Note.self).isEmpty)
        #expect(try await watch.notices().map(\.kind) == [.conflict])
    }

    @Test func deletingWhatIsAlreadyDeletedNeedsNoNotice() async throws {
        let (phone, watch) = (try device(server), try device(server))
        let id = try await phone.create(Note.self, note("a"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        try await phone.delete(Note.self, id: id)
        try await watch.delete(Note.self, id: id)
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        #expect(try await watch.notices().isEmpty)
        #expect(try await phone.notices().isEmpty)
    }

    @Test func aRejectedCreateIsRemovedWithANotice() async throws {
        let phone = try device(server)
        let id = try await phone.create(Note.self, note("invalid"))
        try await phone.update(Note.self, id: id, note("invalid"))
        #expect(await phone.sync() == .synced)
        #expect(try await phone.item(Note.self, id: id) == nil)
        #expect(try await phone.pendingCount() == 0)
        #expect(try await phone.notices().map(\.kind) == [.rejected(reason: "invalid_payload")])
        #expect(await server.rows.isEmpty)
    }

    @Test func changesOlderThanTheRetentionWindowAreDroppedUnsent() async throws {
        let clock = TestClock()
        let phone = try device(server, clock: clock)
        let id = try await phone.create(Note.self, note("a"))
        clock.advance(days: 91)
        #expect(await phone.sync() == .synced)
        #expect(await server.pushes.isEmpty)
        #expect(await server.rows.isEmpty)
        #expect(try await phone.item(Note.self, id: id) == nil)
        let notice = try #require(try await phone.notices().first)
        #expect(notice.kind == .expired && notice.payload(as: Note.self) == note("a"))
        try await phone.dismiss(notice)
        #expect(try await phone.notices().isEmpty)
    }
}

/// Regressions from review: notices are never lost, expiry holds at send time, reapply is idempotent.
@Suite struct SyncNoticeTests {
    let server = FakeSyncServer()

    @Test func aRestoreQueuedAfterAConflictingDeleteGetsANotice() async throws {
        let (phone, watch) = (try device(server), try device(server))
        let id = try await phone.create(Note.self, note("a"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        try await phone.delete(Note.self, id: id)
        #expect(await phone.sync() == .synced)
        try await watch.delete(Note.self, id: id)
        try await watch.restore(Note.self, id: id)
        #expect(await watch.sync() == .synced)

        let notice = try #require(try await watch.notices().first)
        #expect(notice.kind == .conflict && notice.payload(as: Note.self) == note("a"))
        // Reapplying restores the same row from its tombstone.
        #expect(try await watch.reapply(notice) == id)
        #expect(await watch.sync() == .synced)
        #expect(await server.texts() == [id: "a"])
        #expect(await server.row(id)?.version == 3)
    }

    @Test func reapplyChangesTheSameRowOnceAndConsumesTheNotice() async throws {
        let (phone, watch) = (try device(server), try device(server))
        let id = try await phone.create(Note.self, note("a"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        try await phone.delete(Note.self, id: id)
        try await watch.update(Note.self, id: id, note("edit"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        let notice = try #require(try await watch.notices().first)

        // A failed reapply leaves the notice and changes nothing.
        await watch.setFaultBeforeSave { throw InjectedFault() }
        await #expect(throws: InjectedFault.self) { try await watch.reapply(notice) }
        await watch.setFaultBeforeSave(nil)
        #expect(try await watch.notices() == [notice])
        #expect(try await watch.pendingCount() == 0)

        #expect(try await watch.reapply(notice) == id)
        await #expect(throws: SyncStoreError.notFound) { try await watch.reapply(notice) }
        #expect(try await watch.pendingCount() == 1)
        #expect(await watch.sync() == .synced)
        #expect(await server.texts() == [id: "edit"])
        #expect(await server.rows.count == 1)
    }

    @Test func reapplyWithoutAServerRowCreatesANewId() async throws {
        let phone = try device(server)
        let id = try await phone.create(Note.self, note("invalid"))
        #expect(await phone.sync() == .synced)
        let notice = try #require(try await phone.notices().first)
        #expect(notice.kind == .rejected(reason: "invalid_payload"))
        let fresh = try #require(try await phone.reapply(notice))
        #expect(fresh != id)
        #expect(try await phone.item(Note.self, id: id) == nil)
        let queued = try await phone.queuedMutations()
        #expect(queued.map(\.entityId) == [fresh])
        #expect(queued.map(\.baseVersion) == [nil])
    }

    @Test func reapplyingALostDeleteReturnsTheRow() async throws {
        let (phone, watch) = (try device(server), try device(server))
        let id = try await phone.create(Note.self, note("a"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        try await phone.update(Note.self, id: id, note("b"))
        try await watch.delete(Note.self, id: id)
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        let notice = try #require(try await watch.notices().first)
        #expect(notice.kind == .conflict && notice.localData == nil)
        #expect(try await watch.reapply(notice) == id)
        #expect(await watch.sync() == .synced)
        #expect(await server.row(id)?.deleted == true)
    }

    @Test func expiryTellsRowsOfDifferentEntitiesApart() async throws {
        let clock = TestClock()
        let phone = try device(server, clock: clock)
        let id = UUID.v7()
        try await phone.create(Note.self, id: id, note("note"))
        try await phone.create(Memo.self, id: id, note("memo"))
        clock.advance(days: 91)
        #expect(await phone.sync() == .synced)
        #expect(await server.pushes.isEmpty)
        #expect(try await phone.notices().map(\.kind) == [.expired, .expired])
        #expect(try await phone.pendingCount() == 0)
    }

    @Test func aChangeThatExpiresDuringThePushIsNotSent() async throws {
        let clock = TestClock()
        let phone = try device(SlowTransport(server: server, clock: clock, days: 91), clock: clock)
        let id = try await phone.create(Note.self, note("a"))
        try await phone.update(Note.self, id: id, note("b"))
        #expect(await phone.sync() == .synced)
        // The create went out; the edit waited for the next batch and was too old by then.
        #expect(await server.pushes.count == 1)
        #expect(await server.texts() == [id: "a"])
        #expect(try await phone.notices().map(\.kind) == [.expired])
        #expect(try await texts(phone) == [id: "a"])
    }
}

/// Pull, cursor expiry and the full resync.
@Suite struct SyncPullTests {
    let server = FakeSyncServer()

    @Test func pullsTheOtherDevicesChangesIncludingDeletes() async throws {
        let (phone, watch) = (try device(server), try device(server))
        let kept = try await phone.create(Note.self, note("a"))
        let removed = try await phone.create(Note.self, note("b"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        #expect(try await texts(watch) == [kept: "a", removed: "b"])
        try await phone.update(Note.self, id: kept, note("a2"))
        try await phone.delete(Note.self, id: removed)
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        #expect(try await texts(watch) == [kept: "a2"])
        #expect(try await watch.item(Note.self, id: kept)?.version == 2)
        // The tombstone keeps the last payload locally, so an undo can restore it.
        try await watch.restore(Note.self, id: removed)
        #expect(await watch.sync() == .synced)
        #expect(await phone.sync() == .synced)
        #expect(try await texts(phone) == [kept: "a2", removed: "b"])
        #expect(try await server.row(removed)?.version == 3)
    }

    @Test func anEditOfAPurgedRowIsGoneAndTheExpiredCursorResyncs() async throws {
        let (phone, watch) = (try device(server), try device(server))
        let id = try await phone.create(Note.self, note("a"))
        let other = try await phone.create(Note.self, note("b"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        try await phone.delete(Note.self, id: id)
        #expect(await phone.sync() == .synced)
        await server.purge()

        try await watch.update(Note.self, id: id, note("offline edit"))
        #expect(await watch.sync() == .synced)
        #expect(try await watch.notices().map(\.kind) == [.gone])
        #expect(try await texts(watch) == [other: "b"])
        #expect(try await server.texts() == [other: "b"])
    }

    @Test func aResyncReplacesTheStoreAndKeepsThePendingOutbox() async throws {
        let (phone, watch) = (try device(server), try device(server))
        let edited = try await phone.create(Note.self, note("a"))
        let deleted = try await phone.create(Note.self, note("b"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        // Meanwhile: more rows than one snapshot page, a delete, and the purge that expires the watch's cursor.
        let added = try await phone.create(Note.self, note("c"))
        let more = try await phone.create(Note.self, note("d"))
        try await phone.delete(Note.self, id: deleted)
        #expect(await phone.sync() == .synced)
        await server.purge()

        try await watch.update(Note.self, id: edited, note("a watch"))
        let created = try await watch.create(Note.self, note("e"))
        let queued = try await watch.queuedMutations()
        try await watch.pull()
        #expect(try await watch.queuedMutations() == queued)
        #expect(try await texts(watch) == [edited: "a watch", added: "c", more: "d", created: "e"])

        #expect(await watch.sync() == .synced)
        #expect(await phone.sync() == .synced)
        let expected = [edited: "a watch", added: "c", more: "d", created: "e"]
        #expect(await server.texts() == expected)
        #expect(try await texts(watch) == expected)
        #expect(try await texts(phone) == expected)
        #expect(try await watch.notices().isEmpty)
    }

    @Test func aResyncKeepsTheUndoOfAFreshDelete() async throws {
        let (phone, watch) = (try device(server), try device(server))
        let fresh = try await phone.create(Note.self, note("a"))
        let unrelated = try await phone.create(Note.self, note("u"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        try await watch.delete(Note.self, id: unrelated)
        #expect(await watch.sync() == .synced)
        await server.purge()

        // The push applies the delete, then the pull hits the purge mark (410) and resyncs.
        try await phone.delete(Note.self, id: fresh)
        #expect(await phone.sync() == .synced)
        #expect(await server.row(fresh)?.deleted == true)
        try await phone.restore(Note.self, id: fresh)
        #expect(await phone.sync() == .synced)
        #expect(await server.texts() == [fresh: "a"])
        #expect(await server.row(fresh)?.version == 3)
        #expect(try await phone.notices().isEmpty)
    }

    @Test func aRowWrittenDuringTheSnapshotArrivesByTheFollowingPull() async throws {
        let (phone, watch) = (try device(server), try device(server))
        let ids = [
            try await phone.create(Note.self, note("1")), try await phone.create(Note.self, note("2")),
            try await phone.create(Note.self, note("3")),
        ]
        let gone = try await phone.create(Note.self, note("x"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        try await phone.delete(Note.self, id: gone)
        #expect(await phone.sync() == .synced)
        await server.purge()

        // Another device edits a row after the snapshot's first page: past the watermark, so not in the snapshot.
        let edited = try #require(ids.max { $0.uuidString < $1.uuidString })
        await server.writeDuringNextSnapshot(
            SyncMutation(
                mutationId: UUID(), entity: Note.key, entityId: edited, op: .upsert, baseVersion: 1,
                payload: try Note.encode(note("late")), clientTime: Date()))
        #expect(await watch.sync() == .synced)
        #expect(try await watch.item(Note.self, id: edited)?.payload == note("late"))
        #expect(try await texts(watch) == server.texts())
    }

    @Test func reapplyAfterAPurgeCreatesANewRowThatAStaleEditCantOverwrite() async throws {
        let (phone, watch, pad) = (try device(server), try device(server), try device(server))
        let id = try await phone.create(Note.self, note("a"))
        #expect(await phone.sync() == .synced)
        #expect(await watch.sync() == .synced)
        #expect(await pad.sync() == .synced)
        try await phone.delete(Note.self, id: id)
        #expect(await phone.sync() == .synced)
        await server.purge()

        // Both offline devices still edit v1 of the purged row.
        try await watch.update(Note.self, id: id, note("watch"))
        try await pad.update(Note.self, id: id, note("pad"))
        #expect(await watch.sync() == .synced)
        let notice = try #require(try await watch.notices().first)
        #expect(notice.kind == .gone)
        let fresh = try #require(try await watch.reapply(notice))
        #expect(fresh != id)
        #expect(await watch.sync() == .synced)

        // The pad's stale edit of the old id finds nothing to overwrite.
        #expect(await pad.sync() == .synced)
        #expect(try await pad.notices().map(\.kind) == [.gone])
        #expect(await server.texts() == [fresh: "watch"])
        #expect(try await texts(pad) == [fresh: "watch"])
    }

    @Test func aRowRecreatedUnderARetainedTombstonesIdIsPulled() async throws {
        let phone = try device(server)
        let id = try await phone.create(Note.self, note("a"))
        #expect(await phone.sync() == .synced)
        try await phone.delete(Note.self, id: id)
        #expect(await phone.sync() == .synced)
        await server.purge()
        // A create of the same id after the purge (ADR-0004's known gap): version 1, below the kept tombstone's 2.
        _ = try await server.push([
            SyncMutation(
                mutationId: UUID(), entity: Note.key, entityId: id, op: .upsert, baseVersion: nil,
                payload: try Note.encode(note("again")), clientTime: Date())
        ])
        #expect(await phone.sync() == .synced)
        #expect(try await texts(phone) == [id: "again"])
        #expect(try await phone.item(Note.self, id: id)?.version == 1)
    }

    @Test func parallelSyncCallsShareOneRun() async throws {
        let phone = try device(server)
        try await phone.create(Note.self, note("a"))
        async let first = phone.sync()
        async let second = phone.sync()
        #expect(await [first, second] == [.synced, .synced])
        #expect(await server.pushes.count == 1)
    }
}
