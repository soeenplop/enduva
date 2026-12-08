import EnduvaAPIClient
import Foundation

/// The last check before a request with health data leaves the device. It runs in the API client after the access
/// token is in hand (`AuthModel.sessionClient(forSession:admit:)`), so a sign-out or consent withdrawal that lands
/// while a token refresh is awaited still stops the send.
public enum HealthDataSendGate {
    /// Thrown by `admission` when the request carries health data but consent is no longer given.
    public struct Refused: Error, Equatable, Sendable {}

    /// The sync batch the current task is sending, so `admission` can tell whether that push carries health data.
    @TaskLocal public static var pushingBatch: [SyncMutation]?

    /// The synced entities that are health data.
    static let healthEntityKeys: Set<String> = [
        ActivityEntity.key, Vo2maxReadingEntity.key, WorkoutEntity.key, WorkoutExerciseEntity.key,
        WorkoutSetEntity.key, DiaryEntryEntity.key, WaterEntryEntity.key, BodyMetricEntity.key,
    ]

    /// Whether a sync batch writes activities, VO2max readings, strength workouts, diary or water entries or body
    /// metrics (health data). Deletes need no consent.
    public static func carriesHealthData(_ batch: [SyncMutation]) -> Bool {
        batch.contains { healthEntityKeys.contains($0.entity) && $0.op != .delete }
    }

    /// Whether the request carries health data: a stream upload, or a sync push that writes health data.
    public static func carriesHealthData(operationID: String, batch: [SyncMutation]?) -> Bool {
        operationID == Operations.putActivityStreams.id || carriesHealthData(batch ?? [])
    }

    /// The `admit` check for a session-bound client: every request needs the session, and a request with health data
    /// also needs the consent.
    public static func admission(
        isSessionActive: @escaping @Sendable () async -> Bool,
        hasConsent: @escaping @Sendable () async -> Bool
    ) -> @Sendable (_ operationID: String) async throws -> Void {
        { operationID in
            guard await isSessionActive() else { throw AuthSessionError.sessionEnded }
            guard carriesHealthData(operationID: operationID, batch: pushingBatch) else { return }
            guard await hasConsent() else { throw Refused() }
        }
    }
}
