import Foundation
import Testing

@testable import EnduvaKit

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

    @Test func gainingASyncFeatureRefreshesTheStoreOnceAndKeepsPendingEdits() async throws {
        let container = try SyncEngine.inMemoryContainer()
        let old = try SyncEngine(container: container, account: account, transport: server)
        let linked = try await old.create(Note.self, note("a"))
        let edited = try await old.create(Note.self, note("b"))
        #expect(await old.sync() == .synced)
        // The old build pulled the row without the feature's fields: here, a payload older than the server's.
        try await old.overwriteServerState(Note.self, id: linked, note("a without the feature"))
        try await old.update(Note.self, id: edited, note("b offline"))
        let queued = try await old.queuedMutations()

        let upgraded = try SyncEngine(
            container: container, account: account, transport: FeaturedTransport(server: server))
        try await upgraded.pull()
        #expect(try await upgraded.queuedMutations() == queued)
        #expect(try await texts(upgraded) == [linked: "a", edited: "b offline"])
        #expect(try await upgraded.storedFeatures() == "dishes")

        // Once refreshed, later pulls are incremental again: a stale row stays as it is.
        try await upgraded.overwriteServerState(Note.self, id: linked, note("stale"))
        #expect(await upgraded.sync() == .synced)
        #expect(try await texts(upgraded) == [linked: "stale", edited: "b offline"])
        #expect(await server.texts() == [linked: "a", edited: "b offline"])
    }
}

/// The fake server behind a client that advertises the `dishes` feature.
private struct FeaturedTransport: SyncTransport {
    let server: FakeSyncServer
    let features = "dishes"
    func push(_ mutations: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult] {
        try await server.push(mutations)
    }
    func pull(cursor: String?, limit: Int) async throws(SyncTransportError) -> SyncChanges {
        try await server.pull(cursor: cursor, limit: limit)
    }
    func snapshot(page: String?) async throws(SyncTransportError) -> SyncSnapshotPage {
        try await server.snapshot(page: page)
    }
}

extension SyncEngine {
    /// Replaces a row's local and server state without a change, like a row pulled by an older build.
    fileprivate func overwriteServerState<E: SyncEntity>(_: E.Type, id: UUID, _ payload: E.Payload) throws {
        let data = try E.encode(payload)
        let row = try #require(try row(E.key, id))
        row.serverData = data
        row.data = data
        try save()
    }

    fileprivate func storedFeatures() throws -> String? { try checkpoint().features }
}
