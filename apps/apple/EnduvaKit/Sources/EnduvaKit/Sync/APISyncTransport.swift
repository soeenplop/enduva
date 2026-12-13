import EnduvaAPIClient
import Foundation

private typealias Schemas = Components.Schemas

/// The sync API through the generated client. Each call maps the HTTP outcome to `SyncTransportError`; nothing is
/// logged here, so no payload (health data) can reach a log.
public struct APISyncTransport: SyncTransport {
    private let client: Client

    /// `client` sends the session's access token, e.g. `AuthModel.client()`.
    public init(client: Client) {
        self.client = client
    }

    /// The optional record fields this build reads and writes (`X-Enduva-Sync-Features`, ADR-0004): `dishes`, a diary
    /// entry's dish link (task 3.9). Without it the server leaves them out of records and keeps them on pushes.
    public let features = "dishes"

    public func push(_ mutations: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult] {
        let body = Schemas.SyncPushRequest(mutations: try mutations.map(Self.wire))
        let response: Operations.syncPush.Output
        do {
            response = try await client.syncPush(
                headers: .init(X_hyphen_Enduva_hyphen_Sync_hyphen_Features: features), body: .json(body))
        } catch {
            let underlying = unwrapAPIClientError(error)
            if underlying is AuthSessionError { throw .signedOut }
            if underlying is HealthDataSendGate.Refused { throw .consentRequired }
            throw .unavailable
        }
        switch response {
        case .ok(let ok):
            guard let results = try? ok.body.json.results.map(Self.result) else { throw .unavailable }
            return results
        case .badRequest, .contentTooLarge: throw .badRequest
        case .unauthorized: throw .signedOut
        default: throw .unavailable
        }
    }

    public func pull(cursor: String?, limit: Int) async throws(SyncTransportError) -> SyncChanges {
        let response: Operations.syncPull.Output
        do {
            response = try await client.syncPull(
                query: .init(cursor: cursor, limit: limit),
                headers: .init(X_hyphen_Enduva_hyphen_Sync_hyphen_Features: features))
        } catch {
            if unwrapAPIClientError(error) is AuthSessionError { throw .signedOut }
            throw .unavailable
        }
        switch response {
        case .ok(let ok):
            guard let page = try? ok.body.json, let changes = try? page.changes.map(Self.record) else {
                throw .unavailable
            }
            return SyncChanges(changes: changes, cursor: page.cursor, hasMore: page.hasMore)
        case .gone: throw .cursorExpired
        case .badRequest: throw .badRequest
        case .unauthorized: throw .signedOut
        default: throw .unavailable
        }
    }

    public func snapshot(page: String?) async throws(SyncTransportError) -> SyncSnapshotPage {
        let response: Operations.syncSnapshot.Output
        do {
            response = try await client.syncSnapshot(
                query: .init(page: page), headers: .init(X_hyphen_Enduva_hyphen_Sync_hyphen_Features: features))
        } catch {
            if unwrapAPIClientError(error) is AuthSessionError { throw .signedOut }
            throw .unavailable
        }
        switch response {
        case .ok(let ok):
            guard let page = try? ok.body.json, let records = try? page.records.map(Self.record) else {
                throw .unavailable
            }
            return SyncSnapshotPage(records: records, nextPage: page.nextPage, cursor: page.cursor)
        case .badRequest: throw .badRequest
        case .unauthorized: throw .signedOut
        default: throw .unavailable
        }
    }

    private static func wire(_ mutation: SyncMutation) throws(SyncTransportError) -> Schemas.SyncMutation {
        let (mutationId, entityId) = (mutation.mutationId.wire, mutation.entityId.wire)
        switch (mutation.op, mutation.baseVersion, mutation.payload) {
        case (.upsert, let base, let payload?):
            return .upsert(
                .init(
                    mutationId: mutationId, entity: mutation.entity, entityId: entityId,
                    clientTime: mutation.clientTime, op: .upsert, baseVersion: base, payload: try convert(payload)))
        case (.delete, let base?, _):
            return .delete(
                .init(
                    mutationId: mutationId, entity: mutation.entity, entityId: entityId,
                    clientTime: mutation.clientTime, op: .delete, baseVersion: base))
        case (.restore, let base?, let payload?):
            return .restore(
                .init(
                    mutationId: mutationId, entity: mutation.entity, entityId: entityId,
                    clientTime: mutation.clientTime, op: .restore, baseVersion: base, payload: try convert(payload)))
        default:
            // The outbox never builds these; sending one would fail the whole batch.
            throw .badRequest
        }
    }

    private static func result(_ result: Schemas.SyncMutationResult) throws -> SyncResult {
        guard let mutationId = UUID(uuidString: result.mutationId) else { throw SyncTransportError.unavailable }
        let status: SyncResult.Status =
            switch result.status {
            case .applied: .applied
            case .conflict: .conflict
            case .gone: .gone
            case .rejected: .rejected(reason: result.reason ?? "")
            }
        return SyncResult(
            mutationId: mutationId, status: status, duplicate: result.duplicate, version: result.version,
            record: try result.record.map(record))
    }

    private static func record(_ record: Schemas.SyncRecord) throws -> SyncRecord {
        guard let id = UUID(uuidString: record.id) else { throw SyncTransportError.unavailable }
        return SyncRecord(
            entity: record.entity, id: id, version: record.version, deleted: record.deleted,
            data: try record.data.map { try encoder.encode($0) })
    }

    /// Re-decodes a JSON object as one of the generated free-form payload types.
    private static func convert<T: Decodable>(_ json: Data) throws(SyncTransportError) -> T {
        do { return try JSONDecoder().decode(T.self, from: json) } catch { throw .badRequest }
    }

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return encoder
    }()
}

extension UUID {
    /// The lowercase form the API sends and compares, also in payload ids.
    var wire: String { uuidString.lowercased() }
}
