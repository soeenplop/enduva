import Foundation

// The client side of the sync protocol (ADR-0004) as plain values, so the engine can be tested against an in-memory
// server and doesn't depend on the generated client's types. Payloads are the JSON objects the entity contracts
// describe, kept as encoded bytes: the engine never looks inside them.

public enum SyncOp: String, Sendable, Codable {
    /// A create without `baseVersion`, an update with it. Never revives a tombstone.
    case upsert
    case delete
    /// Brings a tombstone back with its exact version: only an explicit user undo.
    case restore
}

/// One outbox mutation as it goes to `POST /v1/sync/push`.
public struct SyncMutation: Sendable, Equatable {
    public let mutationId: UUID
    public let entity: String
    public let entityId: UUID
    public let op: SyncOp
    public let baseVersion: Int?
    /// The whole entity state (JSON object) for `upsert` and `restore`, nil for `delete`.
    public let payload: Data?
    public let clientTime: Date

    public init(
        mutationId: UUID, entity: String, entityId: UUID, op: SyncOp, baseVersion: Int?, payload: Data?,
        clientTime: Date
    ) {
        self.mutationId = mutationId
        self.entity = entity
        self.entityId = entityId
        self.op = op
        self.baseVersion = baseVersion
        self.payload = payload
        self.clientTime = clientTime
    }
}

/// A row as the server holds it: live with `data`, or a tombstone (`deleted`, no `data`).
public struct SyncRecord: Sendable, Equatable {
    public let entity: String
    public let id: UUID
    public let version: Int
    public let deleted: Bool
    public let data: Data?

    public init(entity: String, id: UUID, version: Int, deleted: Bool, data: Data?) {
        self.entity = entity
        self.id = id
        self.version = version
        self.deleted = deleted
        self.data = data
    }
}

/// The server's answer to one mutation. `duplicate` results carry the stored status and the current record.
public struct SyncResult: Sendable, Equatable {
    public enum Status: Sendable, Equatable {
        case applied
        /// Stale base version, a tombstone (delete wins), or an id that exists: `record` is the server state.
        case conflict
        /// The row doesn't exist: never created, or a tombstone already purged.
        case gone
        /// `reason` is one of the server's codes, e.g. `invalid_payload` or `consent_required`.
        case rejected(reason: String)
    }

    public let mutationId: UUID
    public let status: Status
    public let duplicate: Bool
    public let version: Int?
    public let record: SyncRecord?

    public init(mutationId: UUID, status: Status, duplicate: Bool = false, version: Int?, record: SyncRecord?) {
        self.mutationId = mutationId
        self.status = status
        self.duplicate = duplicate
        self.version = version
        self.record = record
    }
}

/// One page of `GET /v1/sync/pull`.
public struct SyncChanges: Sendable, Equatable {
    public let changes: [SyncRecord]
    public let cursor: String
    public let hasMore: Bool

    public init(changes: [SyncRecord], cursor: String, hasMore: Bool) {
        self.changes = changes
        self.cursor = cursor
        self.hasMore = hasMore
    }
}

/// One page of `GET /v1/sync/snapshot`: live rows only. The last page has no `nextPage` and carries the `cursor` to
/// continue pulling from.
public struct SyncSnapshotPage: Sendable, Equatable {
    public let records: [SyncRecord]
    public let nextPage: String?
    public let cursor: String?

    public init(records: [SyncRecord], nextPage: String?, cursor: String?) {
        self.records = records
        self.nextPage = nextPage
        self.cursor = cursor
    }
}

public enum SyncTransportError: Error, Equatable {
    /// `401`: the API refused the session.
    case signedOut
    /// `410 sync_cursor_expired`: the cursor may have missed a purged tombstone; a full resync follows.
    case cursorExpired
    /// `400`: the request didn't match the contract. Retrying it unchanged won't help.
    case badRequest
    /// No connection, a timeout, `429`, `5xx` or an answer that doesn't decode. Worth a retry later.
    case unavailable
    /// The client's send gate refused the request before it left: health-data consent is no longer given.
    case consentRequired
}

/// How the engine talks to the sync API. Injected, so tests can use an in-memory server.
public protocol SyncTransport: Sendable {
    /// At most `SyncTransportLimits.pushBatch` mutations, applied in order; one result per mutation.
    func push(_ mutations: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult]
    func pull(cursor: String?, limit: Int) async throws(SyncTransportError) -> SyncChanges
    func snapshot(page: String?) async throws(SyncTransportError) -> SyncSnapshotPage
    /// The optional record fields this client reads and writes (`X-Enduva-Sync-Features`, ADR-0004), comma-separated.
    /// When it gains one, the engine refreshes its store once: rows pulled before carry no such fields.
    var features: String { get }
}

extension SyncTransport {
    public var features: String { "" }
}

public enum SyncTransportLimits {
    /// Most mutations one push may carry (`SYNC_PUSH_MAX`).
    public static let pushBatch = 100
    /// Target maximum JSON request body per push batch (safely below the API's 1 MiB limit, ADR-0003).
    public static let pushMaxBytes = 768 * 1024
    /// Rows asked for per pull page (the API's default; at most 1000).
    public static let pullPage = 500
}
