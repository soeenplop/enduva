import Foundation
import Testing

@testable import EnduvaKit

private let entityId = UUID(uuidString: "0193A1B2-C3D4-7E5F-8A9B-0C1D2E3F4A5B")!
private let mutationId = UUID(uuidString: "0193A1B2-C3D4-7E5F-8A9B-000000000001")!

private func problem(_ status: Int, _ code: String) -> (Int, String) {
    (status, #"{"type":"about:blank","title":"x","status":\#(status),"code":"\#(code)"}"#)
}

/// The API transport against the per-test stub server: wire format and status mapping.
@Suite struct APISyncTransportTests {
    let server = APIStub.server()
    var transport: APISyncTransport { APISyncTransport(client: server.config.api.client { "access" }) }

    @Test func pushesMutationsAndReadsTheirResults() async throws {
        server.answer = (
            200,
            #"{"results":[{"mutationId":"0193a1b2-c3d4-7e5f-8a9b-000000000001","status":"applied","duplicate":false,"version":2,"record":{"entity":"note","id":"0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b","version":2,"deleted":false,"data":{"text":"b"}}},{"mutationId":"0193a1b2-c3d4-7e5f-8a9b-000000000002","status":"rejected","duplicate":true,"version":null,"reason":"invalid_payload"}]}"#
        )
        let update = SyncMutation(
            mutationId: mutationId, entity: "note", entityId: entityId, op: .upsert, baseVersion: 1,
            payload: Data(#"{"text":"b"}"#.utf8), clientTime: Date(timeIntervalSince1970: 0))
        let delete = SyncMutation(
            mutationId: UUID(), entity: "note", entityId: entityId, op: .delete, baseVersion: 2, payload: nil,
            clientTime: Date(timeIntervalSince1970: 0))
        let results = try await transport.push([update, delete])

        let sent = try #require(server.request?.body["mutations"] as? [[String: Any]])
        #expect(server.request?.path == "/v1/sync/push" && server.authorization == "Bearer access")
        #expect(sent[0]["mutationId"] as? String == "0193a1b2-c3d4-7e5f-8a9b-000000000001")
        #expect(sent[0]["entityId"] as? String == "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b")
        #expect(sent[0]["op"] as? String == "upsert" && sent[0]["baseVersion"] as? Int == 1)
        #expect((sent[0]["payload"] as? [String: String])?["text"] == "b")
        #expect(sent[1]["op"] as? String == "delete" && sent[1]["payload"] == nil)

        #expect(results.count == 2)
        #expect(results[0].mutationId == mutationId && results[0].status == .applied && results[0].version == 2)
        #expect(results[0].record?.id == entityId && results[0].record?.data == Data(#"{"text":"b"}"#.utf8))
        #expect(results[1].status == .rejected(reason: "invalid_payload") && results[1].duplicate)
    }

    @Test func pullsAPageOfChangesIncludingTombstones() async throws {
        server.answer = (
            200,
            #"{"changes":[{"entity":"note","id":"0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b","version":3,"deleted":true,"data":null}],"cursor":"c2","hasMore":true}"#
        )
        let page = try await transport.pull(cursor: "c1", limit: 500)
        #expect(server.request?.path == "/v1/sync/pull")
        #expect(
            page
                == SyncChanges(
                    changes: [SyncRecord(entity: "note", id: entityId, version: 3, deleted: true, data: nil)],
                    cursor: "c2", hasMore: true))
    }

    @Test func readsASnapshotPage() async throws {
        server.answer = (200, #"{"records":[],"nextPage":null,"cursor":"w9"}"#)
        let page = try await transport.snapshot(page: nil)
        #expect(server.request?.path == "/v1/sync/snapshot")
        #expect(page == SyncSnapshotPage(records: [], nextPage: nil, cursor: "w9"))
    }

    @Test func anExpiredCursorAsksForAResync() async {
        server.answer = problem(410, "sync_cursor_expired")
        await #expect(throws: SyncTransportError.cursorExpired) { try await transport.pull(cursor: "old", limit: 500) }
    }

    @Test func mapsTheOtherAnswers() async {
        server.answer = problem(401, "device_revoked")
        await #expect(throws: SyncTransportError.signedOut) { try await transport.snapshot(page: nil) }
        server.answer = problem(400, "bad_request")
        await #expect(throws: SyncTransportError.badRequest) { try await transport.push([]) }
        server.answer = problem(503, "unavailable")
        await #expect(throws: SyncTransportError.unavailable) { try await transport.pull(cursor: nil, limit: 1) }
        server.answer = (200, "{}")
        await #expect(throws: SyncTransportError.unavailable) { try await transport.pull(cursor: nil, limit: 1) }
    }

    @Test func idsAreVersion7AndSortByTime() {
        let early = UUID.v7(now: Date(timeIntervalSince1970: 1_700_000_000))
        let late = UUID.v7(now: Date(timeIntervalSince1970: 1_700_000_001))
        #expect(early.uuidString.dropFirst(14).first == "7")
        #expect(["8", "9", "A", "B"].contains(early.uuidString.dropFirst(19).first))
        #expect(early.uuidString < late.uuidString)
        #expect(early.uuidString.hasPrefix("018BCFE5-6800"))
    }
}
