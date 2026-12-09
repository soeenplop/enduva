import Foundation

/// Who records a strength workout and who alone saves it to Apple Health, per the recording-mode table
/// (02-architecture → Strength session recording, task 2.9). Pure decisions on the synced workout and what the device
/// knows locally; the devices carry them out.
public enum HealthSaveAuthority {
    /// The recording of a workout started on the iPhone: mirrored when a paired Watch with Enduva can be woken (it
    /// records and saves), phone-only otherwise or when the user chose "without Watch" (the iPhone saves).
    public static func phoneStart(watchAvailable: Bool, withoutWatch: Bool = false) -> WorkoutRecording {
        watchAvailable && !withoutWatch ? .mirroredFromPhone : .phoneOnly
    }

    /// The recording of a workout started on the Watch: mirrored to a reachable iPhone, Watch-only otherwise. The
    /// Watch records and saves either way.
    public static func watchStart(phoneReachable: Bool) -> WorkoutRecording {
        phoneReachable ? .mirroredFromWatch : .watchOnly
    }

    /// Whether a session bound to this workout still has authority to save it.
    static func canWatchSave(_ workout: WorkoutData) -> Bool {
        workout.healthkitSaveOwner == .watch && workout.healthkitStatus == .recording
    }

    /// What the Watch does about a workout's Health save. `recording` is whether this Watch's workout session records
    /// it right now.
    public static func watchAction(for workout: WorkoutData, recording: Bool) -> WatchHealthAction {
        guard canWatchSave(workout) else { return recording ? .discard : .none }
        guard let endedAt = workout.endedAt else { return .none }
        // Finished (here, or on the iPhone): the session ends at the authoritative end time and saves. Without a
        // session (power loss, failed recovery) the recording is lost, unless its save went through before.
        return recording ? .endAndSave(at: endedAt) : .reportLost
    }

    /// What the iPhone does about a workout's Health save.
    public static func phoneAction(for workout: WorkoutData) -> PhoneHealthAction {
        guard workout.healthkitStatus != .saved, workout.endedAt != nil else { return .none }
        switch (workout.healthkitSaveOwner, workout.healthkitStatus) {
        case (.iphone, .recording): return .save(.iphone)
        // The Watch reported its recording lost: the only signal that lets the iPhone save in its place.
        case (.watch, .lost): return .save(.iphoneFallback)
        // The outcome is unknown (a save or its report may still arrive): never a takeover on a timeout, only the
        // user's explicit "Save to Health from iPhone" after a warning.
        case (.watch, .recording): return .pending
        default: return .none
        }
    }
}

/// The Watch's next step for a workout's Health recording.
public enum WatchHealthAction: Equatable, Sendable {
    case none
    /// End the bound session without writing a Health workout.
    case discard
    /// End this Watch's session at the workout's end time and save the `HKWorkout`.
    case endAndSave(at: Date)
    /// No session records it: report `saved` if this Watch's own save of it is in Health, `lost` otherwise.
    case reportLost
}

/// The iPhone's next step for a finished workout.
public enum PhoneHealthAction: Equatable, Sendable {
    case none
    /// Save the `HKWorkout` from the iPhone with this recorder marker (once: a save found in Health is reused).
    case save(HealthRecorder)
    /// "Health save pending": the Watch's outcome is unknown; the user may save from the iPhone after a warning.
    case pending
}

/// The `enduva_recorder` marker of an `HKWorkout`: which device saved it and in what role.
public enum HealthRecorder: String, Sendable, CaseIterable {
    /// The Watch saved its own recording (Watch-only or mirrored), with heart rate.
    case watch
    /// The iPhone saved a phone-only workout it recorded itself.
    case iphone
    /// The iPhone saved in place of the Watch (after `lost`, or the user's explicit fallback).
    case iphoneFallback = "iphone_fallback"
}

extension WorkoutRecording {
    /// Started on the Watch with the iPhone reachable: the Watch records and saves, the iPhone mirrors.
    public static let mirroredFromWatch = WorkoutRecording(
        source: .watch, mode: .mirrored, saveOwner: .watch, status: .recording)
    /// Started on the iPhone, which wakes the Watch: the Watch records and saves, the iPhone mirrors.
    public static let mirroredFromPhone = WorkoutRecording(
        source: .ios, mode: .mirrored, saveOwner: .watch, status: .recording)
    /// Started on the iPhone without a Watch: the iPhone saves the `HKWorkout` when it ends.
    public static let phoneOnly = WorkoutRecording(
        source: .ios, mode: .phone_only, saveOwner: .iphone, status: .recording)
}
