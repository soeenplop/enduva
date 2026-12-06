import Foundation

/// What the iPhone and the Watch send each other about a mirrored workout (task 2.9): over the workout session's data
/// channel (`sendToRemoteWorkoutSession`) while connected, and as a queued `transferUserInfo` for a finish the Watch
/// must get after a disconnect. Set logging is Enduva data: the changes are the sender's outbox mutations, which the
/// receiver adopts with the same ids (`SyncEngine.adopt`), so the API keeps each once whichever device pushes it.
/// The account rides along: a device adopts only a message of the account whose store it writes, so a message queued
/// before a sign-out or relink never lands in the next account (`WorkoutLogger.adopt`).
public struct MirroredWorkoutMessage: Equatable, Sendable {
    public enum Content: Equatable, Sendable {
        /// Either way: changes to the workout, its exercises and sets.
        case changes([SyncMutation])
        /// iPhone → Watch, for a session the iPhone started (`startWatchApp`): the Enduva workout this session
        /// records, with the changes that create it.
        case attach(workoutId: UUID, changes: [SyncMutation])
    }

    /// The account whose store the changes come from.
    public let account: UUID
    public let content: Content

    public init(account: UUID, _ content: Content) {
        self.account = account
        self.content = content
    }

    /// The `transferUserInfo` key the message travels under.
    public static let userInfoKey = "enduva.mirroredWorkout"

    public var changes: [SyncMutation] {
        switch content {
        case .changes(let changes), .attach(_, let changes): changes
        }
    }

    /// The workout a session the iPhone started records, for an `attach`.
    public var attachedWorkout: UUID? {
        if case .attach(let id, _) = content { id } else { nil }
    }

    public func encoded() throws -> Data {
        try JSONEncoder().encode(
            Wire(account: account, attach: attachedWorkout, changes: changes.map(WireMutation.init)))
    }

    public init(_ data: Data) throws {
        let wire = try JSONDecoder().decode(Wire.self, from: data)
        let changes = try wire.changes.map { try $0.mutation() }
        self.init(
            account: wire.account, wire.attach.map { .attach(workoutId: $0, changes: changes) } ?? .changes(changes))
    }

    /// The message as `transferUserInfo` carries it.
    public func userInfo() throws -> [String: Any] { [Self.userInfoKey: try encoded()] }

    /// The message in a `transferUserInfo`; nil for anything else.
    public init?(userInfo: [String: Any]) {
        guard let data = userInfo[Self.userInfoKey] as? Data, let message = try? Self(data) else { return nil }
        self = message
    }

    private struct Wire: Codable {
        var account: UUID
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

    /// The workout changes this device hasn't pushed yet, oldest first. Sending them again is harmless.
    public func outgoingChanges() async throws -> [SyncMutation] {
        try await engine.pendingMutations(of: Self.mirroredEntities)
    }

    /// The message for the other device with every workout change it may not have yet, attaching the workout `attach`
    /// to a session the iPhone started.
    public func outgoingMessage(attach: UUID? = nil) async throws -> MirroredWorkoutMessage {
        let changes = try await outgoingChanges()
        return MirroredWorkoutMessage(
            account: engine.account, attach.map { .attach(workoutId: $0, changes: changes) } ?? .changes(changes))
    }

    /// Ends the workout now and returns, captured in the same step, the message that hands the finish and every
    /// change before it to the other device (attaching `attach` to a session the iPhone started): a sync running
    /// meanwhile can't push them out of the outbox before they are captured, and a Watch that never got the first
    /// attach can still bind its waiting session with this one message (task 2.9).
    public func finish(_ id: UUID, message attach: UUID?) async throws -> MirroredWorkoutMessage {
        let endedAt = now()
        guard
            let changes = try await engine.modifyCapturing(
                WorkoutEntity.self, id: id, pending: Self.mirroredEntities,
                { workout in
                    workout.endedAt = endedAt
                    return true
                })
        else { throw SyncStoreError.notFound }
        return MirroredWorkoutMessage(
            account: engine.account, attach.map { .attach(workoutId: $0, changes: changes) } ?? .changes(changes))
    }

    /// Takes the other device's message; returns the ids of the rows that changed. A message of another account (one
    /// queued before a sign-out or relink) changes nothing.
    @discardableResult
    public func adopt(_ message: MirroredWorkoutMessage) async throws -> Set<UUID> {
        guard message.account == engine.account else { return [] }
        return try await adopt(message.changes)
    }

    /// Takes the other device's workout changes of this account.
    func adopt(_ changes: [SyncMutation]) async throws -> Set<UUID> {
        try await engine.adopt(changes.filter { Self.mirroredEntities.contains($0.entity) })
    }
}
