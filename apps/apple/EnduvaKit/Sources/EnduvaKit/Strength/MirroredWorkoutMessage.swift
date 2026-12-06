import Foundation

/// What the iPhone and the Watch send each other about a mirrored workout (task 2.9): over the workout session's data
/// channel (`sendToRemoteWorkoutSession`) while connected, and as a queued `transferUserInfo` for a finish the Watch
/// must get after a disconnect. Set logging is Enduva data: the changes are the sender's outbox mutations, which the
/// receiver adopts with the same ids (`SyncEngine.adopt`), so the API keeps each once whichever device pushes it.
public enum MirroredWorkoutMessage: Equatable, Sendable {
    /// Either way: changes to the workout, its exercises and sets.
    case changes([SyncMutation])
    /// iPhone → Watch, for a session the iPhone started (`startWatchApp`): the Enduva workout this session records,
    /// with the changes that create it.
    case attach(workoutId: UUID, changes: [SyncMutation])

    /// The `transferUserInfo` key the message travels under.
    public static let userInfoKey = "enduva.mirroredWorkout"

    public var changes: [SyncMutation] {
        switch self {
        case .changes(let changes), .attach(_, let changes): changes
        }
    }

    public func encoded() throws -> Data {
        let wire: Wire =
            switch self {
            case .changes(let changes): Wire(attach: nil, changes: changes.map(WireMutation.init))
            case .attach(let id, let changes): Wire(attach: id, changes: changes.map(WireMutation.init))
            }
        return try JSONEncoder().encode(wire)
    }

    public init(_ data: Data) throws {
        let wire = try JSONDecoder().decode(Wire.self, from: data)
        let changes = try wire.changes.map { try $0.mutation() }
        self = wire.attach.map { .attach(workoutId: $0, changes: changes) } ?? .changes(changes)
    }

    /// The message as `transferUserInfo` carries it.
    public func userInfo() throws -> [String: Any] { [Self.userInfoKey: try encoded()] }

    /// The message in a `transferUserInfo`; nil for anything else.
    public init?(userInfo: [String: Any]) {
        guard let data = userInfo[Self.userInfoKey] as? Data, let message = try? Self(data) else { return nil }
        self = message
    }

    private struct Wire: Codable {
        var attach: UUID?
        var changes: [WireMutation]
    }

    private struct WireMutation: Codable {
        var mutationId: UUID
        var entity: String
        var entityId: UUID
        var op: String
        var baseVersion: Int?
        var payload: Data?
        var clientTime: Date

        init(_ mutation: SyncMutation) {
            (mutationId, entity, entityId, op) = (
                mutation.mutationId, mutation.entity, mutation.entityId, mutation.op.rawValue
            )
            (baseVersion, payload, clientTime) = (mutation.baseVersion, mutation.payload, mutation.clientTime)
        }

        func mutation() throws -> SyncMutation {
            guard let op = SyncOp(rawValue: op) else {
                throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "Unknown op \(op)"))
            }
            return SyncMutation(
                mutationId: mutationId, entity: entity, entityId: entityId, op: op, baseVersion: baseVersion,
                payload: payload, clientTime: clientTime)
        }
    }
}

extension WorkoutLogger {
    /// The entities a mirrored workout exchanges.
    static let mirroredEntities: Set<String> = [WorkoutEntity.key, WorkoutExerciseEntity.key, WorkoutSetEntity.key]

    /// The workout changes this device hasn't pushed yet, for the other device. Sending them again is harmless.
    public func outgoingChanges() async throws -> [SyncMutation] {
        try await engine.pendingMutations(of: Self.mirroredEntities)
    }

    /// Takes the other device's workout changes; returns the ids of the rows that changed.
    @discardableResult
    public func adopt(_ changes: [SyncMutation]) async throws -> Set<UUID> {
        try await engine.adopt(changes.filter { Self.mirroredEntities.contains($0.entity) })
    }
}
