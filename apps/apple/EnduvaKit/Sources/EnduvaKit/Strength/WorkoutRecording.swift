import EnduvaAPIClient
import Foundation

/// Which device logs a workout, which records its workout session and which saves it to Apple Health
/// (02-architecture → Strength session recording).
public struct WorkoutRecording: Sendable, Equatable {
    public let source: WorkoutData.sourcePayload
    public let mode: WorkoutData.recordingModePayload
    public let saveOwner: WorkoutData.healthkitSaveOwnerPayload
    /// The Apple Health state at the start: recording while a workout session runs, none without one.
    public let status: WorkoutData.healthkitStatusPayload?

    /// Logged on the iPhone without a workout session (task 2.6); nothing goes to Apple Health.
    public static let phone = WorkoutRecording(source: .ios, mode: .none, saveOwner: .none, status: nil)
    /// Logged on the Watch alone (task 2.8b): the Watch records the workout session and saves the `HKWorkout`.
    public static let watchOnly = WorkoutRecording(
        source: .watch, mode: .watch_only, saveOwner: .watch, status: .recording)
}

/// What a workout session leaves on the Enduva workout when it ends.
public struct RecordedHealth: Sendable, Equatable {
    /// `saved` with the `HKWorkout`'s UUID, or `lost` when the session or its save failed (the iPhone may take over
    /// only on this explicit signal, task 2.9).
    public var status: WorkoutData.healthkitStatusPayload
    public var workoutUUID: UUID?
    public var avgHeartRate: Double?
    public var maxHeartRate: Double?
    public var energyKcal: Double?

    public init(
        status: WorkoutData.healthkitStatusPayload, workoutUUID: UUID? = nil, avgHeartRate: Double? = nil,
        maxHeartRate: Double? = nil, energyKcal: Double? = nil
    ) {
        self.status = status
        self.workoutUUID = workoutUUID
        self.avgHeartRate = avgHeartRate
        self.maxHeartRate = maxHeartRate
        self.energyKcal = energyKcal
    }
}
