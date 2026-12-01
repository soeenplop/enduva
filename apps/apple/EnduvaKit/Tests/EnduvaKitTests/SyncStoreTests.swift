import Foundation
import Testing

@testable import EnduvaKit

/// A test-only synced entity, like the API's sync suite uses.
enum Note: SyncEntity {
    struct Payload: Codable, Sendable, Equatable {
        var text: String
    }
    static let key = "note"
}

/// A transport that is never reachable.
struct OfflineTransport: SyncTransport {
    func push(_: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult] { throw .unavailable }
    func pull(cursor _: String?, limit _: Int) async throws(SyncTransportError) -> SyncChanges { throw .unavailable }
    func snapshot(page _: String?) async throws(SyncTransportError) -> SyncSnapshotPage { throw .unavailable }
}

func note(_ text: String) -> Note.Payload { Note.Payload(text: text) }

/// The signed-in account of the tests' engines.
let account = UUID(uuidString: "0193A1B2-0000-7000-8000-00000000A11C")!

struct InjectedFault: Error {}

/// Local changes: the store and the outbox they write, before anything is sent.
@Suite struct SyncStoreTests {
    let engine: SyncEngine

    init() throws {
        engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: OfflineTransport())
    }

    @Test func chainsCreateEditDeleteWithPredictedVersions() async throws {
        let id = try await engine.create(Note.self, note("a"))
        try await engine.update(Note.self, id: id, note("b"))
        #expect(try await engine.item(Note.self, id: id)?.version == 2)
        try await engine.delete(Note.self, id: id)

        let queued = try await engine.queuedMutations()
        #expect(queued.map(\.op) == [.upsert, .upsert, .delete])
        #expect(queued.map(\.baseVersion) == [nil, 1, 2])
        #expect(queued.map(\.entityId) == [id, id, id] && queued.allSatisfy { $0.entity == "note" })
        #expect(Set(queued.map(\.mutationId)).count == 3)
        #expect(queued[1].payload == Data(#"{"text":"b"}"#.utf8) && queued[2].payload == nil)
        #expect(try await engine.item(Note.self, id: id) == nil)
        #expect(try await engine.items(Note.self).isEmpty)
        #expect(try await engine.pendingCount() == 3)
    }

    @Test func restoreUndoesADeleteWithTheLastPayload() async throws {
        let id = try await engine.create(Note.self, note("a"))
        try await engine.delete(Note.self, id: id)
        try await engine.restore(Note.self, id: id)
        let item = try #require(try await engine.item(Note.self, id: id))
        #expect(item.payload == note("a") && item.version == 3 && item.pending)
        let restore = try #require(try await engine.queuedMutations().last)
        #expect(restore.op == .restore && restore.baseVersion == 2 && restore.payload == Data(#"{"text":"a"}"#.utf8))
    }

    @Test func refusesChangesThatDontFitTheRowsState() async throws {
        let id = try await engine.create(Note.self, note("a"))
        await #expect(throws: SyncStoreError.exists) { try await engine.create(Note.self, id: id, note("x")) }
        await #expect(throws: SyncStoreError.notDeleted) { try await engine.restore(Note.self, id: id) }
        await #expect(throws: SyncStoreError.notFound) { try await engine.update(Note.self, id: UUID(), note("x")) }
        try await engine.delete(Note.self, id: id)
        await #expect(throws: SyncStoreError.deleted) { try await engine.update(Note.self, id: id, note("x")) }
        await #expect(throws: SyncStoreError.deleted) { try await engine.delete(Note.self, id: id) }
        #expect(try await engine.pendingCount() == 2)
    }

    @Test func listsLiveItemsOldestFirst() async throws {
        let first = try await engine.create(Note.self, id: .v7(now: Date(timeIntervalSince1970: 1)), note("1"))
        let second = try await engine.create(Note.self, id: .v7(now: Date(timeIntervalSince1970: 2)), note("2"))
        #expect(try await engine.items(Note.self).map(\.id) == [first, second])
        #expect(try await engine.items(Note.self).map(\.payload) == [note("1"), note("2")])
    }

    @Test func keepsTheOutboxAcrossLaunches() async throws {
        let container = try SyncEngine.inMemoryContainer()
        let id = try await SyncEngine(container: container, account: account, transport: OfflineTransport())
            .create(Note.self, note("a"))
        let relaunched = try SyncEngine(container: container, account: account, transport: OfflineTransport())
        #expect(try await relaunched.queuedMutations().map(\.entityId) == [id])
        try await relaunched.update(Note.self, id: id, note("b"))
        #expect(try await relaunched.queuedMutations().map(\.baseVersion) == [nil, 1])
    }

    @Test func aFailedWriteLeavesNeitherTheRowChangeNorItsOutboxEntry() async throws {
        let container = try SyncEngine.inMemoryContainer()
        let engine = try SyncEngine(container: container, account: account, transport: OfflineTransport())
        let id = try await engine.create(Note.self, note("a"))
        await engine.setFaultBeforeSave { throw InjectedFault() }
        await #expect(throws: InjectedFault.self) { try await engine.update(Note.self, id: id, note("b")) }
        await #expect(throws: InjectedFault.self) { try await engine.delete(Note.self, id: id) }
        await engine.setFaultBeforeSave(nil)
        // A later successful write must not carry the failed ones along.
        let other = try await engine.create(Note.self, note("c"))

        let relaunched = try SyncEngine(container: container, account: account, transport: OfflineTransport())
        let item = try #require(try await relaunched.item(Note.self, id: id))
        #expect(item.payload == note("a") && item.version == 1)
        #expect(try await relaunched.queuedMutations().map(\.entityId) == [id, other])
    }

    @Test func aStoreBelongsToOneAccount() async throws {
        let container = try SyncEngine.inMemoryContainer()
        _ = try SyncEngine(container: container, account: account, transport: OfflineTransport())
        #expect(throws: SyncStoreError.otherAccount) {
            try SyncEngine(container: container, account: UUID(), transport: OfflineTransport())
        }
    }

    @Test func concurrentFirstOpensForTwoAccountsLeaveOneOwner() async throws {
        for _ in 0..<20 {
            let container = try SyncEngine.inMemoryContainer()
            let accounts = [UUID(), UUID()]
            let opened = await withTaskGroup(of: UUID?.self) { group in
                for candidate in accounts {
                    group.addTask {
                        (try? SyncEngine(container: container, account: candidate, transport: OfflineTransport()))
                            .map { _ in candidate }
                    }
                }
                return await group.reduce(into: [UUID]()) { owners, owner in owner.map { owners.append($0) } }
            }
            #expect(opened.count == 1)
            // The winner's store stays usable; the loser can't open it afterwards either.
            let owner = try #require(opened.first)
            let loser = try #require(accounts.first { $0 != owner })
            #expect(throws: SyncStoreError.otherAccount) {
                try SyncEngine(container: container, account: loser, transport: OfflineTransport())
            }
            let engine = try SyncEngine(container: container, account: owner, transport: OfflineTransport())
            #expect(try await engine.pendingCount() == 0)
        }
    }

    @Test func eachAccountHasItsOwnStoreFile() async throws {
        let (first, second) = (UUID(), UUID())
        defer {
            try? SyncEngine.deleteStore(account: first)
            try? SyncEngine.deleteStore(account: second)
        }
        let id = try await SyncEngine(
            container: SyncEngine.container(account: first), account: first, transport: OfflineTransport()
        ).create(Note.self, note("first's"))
        let other = try SyncEngine(
            container: SyncEngine.container(account: second), account: second, transport: OfflineTransport())
        #expect(try await other.items(Note.self).isEmpty)
        #expect(try await other.pendingCount() == 0)
        #expect(try SyncEngine.storeURL(first) != SyncEngine.storeURL(second))

        let reopened = try SyncEngine(
            container: SyncEngine.container(account: first), account: first, transport: OfflineTransport())
        #expect(try await reopened.item(Note.self, id: id)?.payload == note("first's"))
        try SyncEngine.deleteStore(account: first)
        #expect(!FileManager.default.fileExists(atPath: try SyncEngine.storeURL(first).path))
    }
}
