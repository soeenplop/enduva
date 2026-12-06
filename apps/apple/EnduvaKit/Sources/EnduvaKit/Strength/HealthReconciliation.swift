import Foundation

/// Which app saved an `HKWorkout`, from its `HKSource` bundle id. Only Enduva's own apps count as provenance.
public enum HealthSaveSource: Sendable, Equatable {
    /// The Enduva iPhone app: the only source the iPhone can delete (HealthKit lets an app delete only its own).
    case iphoneApp
    /// The Enduva Watch app (`<iPhone app>.watchkitapp`).
    case watchApp
    /// Any other app or device: never trusted, never deleted.
    case other

    /// Classifies `bundleIdentifier` against the Enduva bundle id `app`; a Watch passes its own id, the suffix goes.
    public init(bundleIdentifier: String, app: String) {
        let app = app.hasSuffix(Self.watchSuffix) ? String(app.dropLast(Self.watchSuffix.count)) : app
        switch bundleIdentifier {
        case app: self = .iphoneApp
        case app + Self.watchSuffix: self = .watchApp
        default: self = .other
        }
    }

    private static let watchSuffix = ".watchkitapp"
}

/// An `HKWorkout` in Health that carries an Enduva workout id (task 2.9), as the reconciliation sees it.
public struct TaggedHealthWorkout: Sendable, Equatable {
    public let uuid: UUID
    public let workoutId: UUID
    /// Nil: an unknown or missing marker, e.g. a workout saved by a later app version.
    public let recorder: HealthRecorder?
    public let session: UUID?
    public let source: HealthSaveSource
    public let startDate: Date

    public init(
        uuid: UUID, workoutId: UUID, recorder: HealthRecorder?, session: UUID?, source: HealthSaveSource,
        startDate: Date
    ) {
        self.uuid = uuid
        self.workoutId = workoutId
        self.recorder = recorder
        self.session = session
        self.source = source
        self.startDate = startDate
    }

    /// Reads the tags of an `HKWorkout`'s metadata; nil without a valid Enduva workout id.
    public init?(uuid: UUID, metadata: [String: Any], source: HealthSaveSource, startDate: Date) {
        guard let id = (metadata[HealthKitMetadataKeys.enduvaWorkoutId] as? String).flatMap(UUID.init(uuidString:))
        else { return nil }
        self.init(
            uuid: uuid, workoutId: id,
            recorder: (metadata[HealthKitMetadataKeys.enduvaRecorder] as? String).flatMap(HealthRecorder.init),
            session: (metadata[HealthKitMetadataKeys.enduvaSessionId] as? String).flatMap(UUID.init(uuidString:)),
            source: source, startDate: startDate)
    }

    /// Provably Enduva's save: a known recorder marker and session id, written by the Enduva app that marker names
    /// (`watch` by the Watch app, `iphone`/`iphone_fallback` by the iPhone app). Nothing else is kept or deleted.
    public var isVerified: Bool {
        guard session != nil, let recorder else { return false }
        return source == (recorder == .watch ? .watchApp : .iphoneApp)
    }
}

/// Exactly one `HKWorkout` per Enduva workout (02-architecture → exactly-once, by reconciliation). Duplicates come from
/// rare races: a Watch save whose report was lost while the user saved from the iPhone, or a save retried after it
/// went through. The Watch's recording (with heart rate) always wins; otherwise the earliest save stays. Only verified
/// saves take part: a sample of unknown provenance is neither kept as the Enduva workout's save nor deleted.
public enum HealthReconciliation {
    /// What to do about one Enduva workout's `HKWorkout`s.
    public struct Plan: Equatable, Sendable {
        public let workoutId: UUID
        /// The workout that stays, and what the Enduva workout should point at.
        public let keep: TaggedHealthWorkout
        /// This app's own duplicates to delete.
        public let delete: [UUID]
    }

    /// The plans for every Enduva workout that has a verified save in `workouts`.
    public static func plans(for workouts: [TaggedHealthWorkout]) -> [Plan] {
        Dictionary(grouping: workouts.filter(\.isVerified), by: \.workoutId).values.compactMap(plan).sorted {
            $0.workoutId.uuidString < $1.workoutId.uuidString
        }
    }

    /// The plan for the verified saves of one Enduva workout.
    static func plan(_ saves: [TaggedHealthWorkout]) -> Plan? {
        // The Watch's recording first, then the earliest; ties by UUID so every run picks the same one.
        let ranked = saves.sorted {
            let (lhs, rhs) = ($0.recorder == .watch, $1.recorder == .watch)
            if lhs != rhs { return lhs }
            if $0.startDate != $1.startDate { return $0.startDate < $1.startDate }
            return $0.uuid.uuidString < $1.uuid.uuidString
        }
        guard let keep = ranked.first else { return nil }
        // Never a Watch recording, and never what another app saved: only this iPhone's own saves, and the keeper
        // (itself verified) always stays, so the last copy is never deleted.
        let delete = ranked.dropFirst().filter { $0.source == .iphoneApp && $0.recorder != .watch }.map(\.uuid)
        return Plan(workoutId: keep.workoutId, keep: keep, delete: delete)
    }

    /// The verified save of `recorder` already in Health for the Enduva workout, so a retried save reuses it instead
    /// of saving again. For the Watch only its own session's save counts: an iPhone fallback never stops the Watch
    /// from saving.
    public static func existingSave(
        of workoutId: UUID, by recorder: HealthRecorder, session: UUID? = nil, in workouts: [TaggedHealthWorkout]
    ) -> TaggedHealthWorkout? {
        workouts.first {
            $0.isVerified && $0.workoutId == workoutId && $0.recorder == recorder
                && (recorder != .watch || $0.session == session)
        }
    }
}

extension HealthKitMetadataKeys {
    /// The metadata of a workout the iPhone saves for the Enduva workout `workoutId`.
    public static func phoneRecording(workoutId: UUID, recorder: HealthRecorder, session: UUID) -> [String: String] {
        [enduvaWorkoutId: workoutId.wire, enduvaRecorder: recorder.rawValue, enduvaSessionId: session.wire]
    }
}
