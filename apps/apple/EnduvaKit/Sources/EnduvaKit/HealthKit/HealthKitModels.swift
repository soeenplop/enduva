import Foundation

/// HealthKit metadata keys used to identify workouts written by Enduva itself so they are skipped on import.
public enum HealthKitMetadataKeys {
    public static let enduvaWorkoutId = "enduva_workout_id"
    public static let legacyEnduvaWorkoutId = "de.enduva.workout_id"
    /// Who saved the workout: `watch`, `iphone` (phone-only) or `iphone_fallback` (`HealthRecorder`, task 2.9;
    /// 02-architecture → Strength session recording).
    public static let enduvaRecorder = "enduva_recorder"
    /// The recording workout session's own id, so a device recognizes its own save of that session.
    public static let enduvaSessionId = "enduva_session_id"

    /// The `enduva_workout_id` value of the Enduva workout `workoutId`, e.g. to query its saves.
    public static func workoutTag(_ workoutId: UUID) -> String { workoutId.wire }

    /// The metadata of a workout the Watch records for the Enduva workout `workoutId` in the session `session`.
    public static func watchRecording(workoutId: UUID, session: UUID) -> [String: String] {
        [
            enduvaWorkoutId: workoutId.wire, enduvaRecorder: HealthRecorder.watch.rawValue,
            enduvaSessionId: session.wire,
        ]
    }
}

/// OS-level HealthKit read-authorization state. Apple Health does not disclose whether the user allowed or denied
/// individual read types, only whether the system prompt still needs to be presented.
public enum HealthKitAuthorizationState: String, Codable, Equatable, Sendable {
    /// HealthKit is not available on this device.
    case unavailable
    /// The system authorization sheet has not been requested for all required read types yet.
    case notRequested
    /// The system authorization sheet has already been presented for the required read types.
    case requested
}

public enum HealthKitSwimmingLocation: Equatable, Sendable {
    case pool
    case openWater
    case unknown
}

public enum HealthKitSportKind: Equatable, Sendable {
    case running
    case cycling
    case hiking
    case walking
    case swimming(HealthKitSwimmingLocation)
    /// A strength session: not imported, Enduva workouts carry its load.
    case strength
    /// Any other sport, with its subtype slug (`padel`, `hiit` …; `HealthKitOtherSport`).
    case other(String)
}

public struct HealthKitLocationPoint: Equatable, Sendable {
    public let timestamp: Date
    public let latitude: Double
    public let longitude: Double
    public let altitude: Double?
    public let speed: Double?
    public let horizontalAccuracy: Double
    public let verticalAccuracy: Double

    public init(
        timestamp: Date,
        latitude: Double,
        longitude: Double,
        altitude: Double? = nil,
        speed: Double? = nil,
        horizontalAccuracy: Double = 0,
        verticalAccuracy: Double = 0
    ) {
        self.timestamp = timestamp
        self.latitude = latitude
        self.longitude = longitude
        self.altitude = altitude
        self.speed = speed
        self.horizontalAccuracy = horizontalAccuracy
        self.verticalAccuracy = verticalAccuracy
    }
}

public struct HealthKitQuantityPoint: Equatable, Sendable {
    public let startDate: Date
    public let endDate: Date
    public let value: Double

    public init(startDate: Date, endDate: Date? = nil, value: Double) {
        self.startDate = startDate
        self.endDate = endDate ?? startDate
        self.value = value
    }
}

public struct HealthKitWorkoutEvent: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case lap
        case segment
        case pause
        case resume
    }

    public let kind: Kind
    public let startDate: Date
    public let endDate: Date
    public let distanceM: Double?
    public let lapLengthM: Double?

    public init(
        kind: Kind,
        startDate: Date,
        endDate: Date,
        distanceM: Double? = nil,
        lapLengthM: Double? = nil
    ) {
        self.kind = kind
        self.startDate = startDate
        self.endDate = endDate
        self.distanceM = distanceM
        self.lapLengthM = lapLengthM
    }
}

/// Plain value snapshot of an `HKWorkout` and its metadata/events.
public struct HealthKitWorkoutRecord: Equatable, Sendable {
    public let id: UUID
    public let sportKind: HealthKitSportKind
    public let isIndoor: Bool
    public let startedAt: Date
    public let endedAt: Date
    public let activeDurationS: Double
    public let timeZoneIdentifier: String
    public let totalDistanceM: Double?
    public let totalEnergyKcal: Double?
    public let elevationAscendedM: Double?
    public let averageSpeedMps: Double?
    public let lapLengthM: Double?
    public let deviceName: String?
    public let isEnduvaOriginated: Bool
    public let events: [HealthKitWorkoutEvent]

    public init(
        id: UUID,
        sportKind: HealthKitSportKind,
        isIndoor: Bool = false,
        startedAt: Date,
        endedAt: Date,
        activeDurationS: Double? = nil,
        timeZoneIdentifier: String = TimeZone.current.identifier,
        totalDistanceM: Double? = nil,
        totalEnergyKcal: Double? = nil,
        elevationAscendedM: Double? = nil,
        averageSpeedMps: Double? = nil,
        lapLengthM: Double? = nil,
        deviceName: String? = nil,
        isEnduvaOriginated: Bool = false,
        events: [HealthKitWorkoutEvent] = []
    ) {
        self.id = id
        self.sportKind = sportKind
        self.isIndoor = isIndoor
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.activeDurationS = activeDurationS ?? max(0, endedAt.timeIntervalSince(startedAt))
        self.timeZoneIdentifier = timeZoneIdentifier
        self.totalDistanceM = totalDistanceM
        self.totalEnergyKcal = totalEnergyKcal
        self.elevationAscendedM = elevationAscendedM
        self.averageSpeedMps = averageSpeedMps
        self.lapLengthM = lapLengthM
        self.deviceName = deviceName
        self.isEnduvaOriginated = isEnduvaOriginated
        self.events = events
    }
}

/// Time-series samples associated with a single HealthKit workout.
public struct HealthKitWorkoutSamples: Equatable, Sendable {
    public let locations: [HealthKitLocationPoint]
    public let heartRateBpm: [HealthKitQuantityPoint]
    public let distanceMeters: [HealthKitQuantityPoint]
    public let speedMps: [HealthKitQuantityPoint]
    public let cadencePerMin: [HealthKitQuantityPoint]
    public let powerWatts: [HealthKitQuantityPoint]
    public let strokeCount: [HealthKitQuantityPoint]

    public static let empty = HealthKitWorkoutSamples()

    public init(
        locations: [HealthKitLocationPoint] = [],
        heartRateBpm: [HealthKitQuantityPoint] = [],
        distanceMeters: [HealthKitQuantityPoint] = [],
        speedMps: [HealthKitQuantityPoint] = [],
        cadencePerMin: [HealthKitQuantityPoint] = [],
        powerWatts: [HealthKitQuantityPoint] = [],
        strokeCount: [HealthKitQuantityPoint] = []
    ) {
        self.locations = locations
        self.heartRateBpm = heartRateBpm
        self.distanceMeters = distanceMeters
        self.speedMps = speedMps
        self.cadencePerMin = cadencePerMin
        self.powerWatts = powerWatts
        self.strokeCount = strokeCount
    }
}

public struct HealthKitAnchoredWorkoutsPage: Equatable, Sendable {
    public let workouts: [HealthKitWorkoutRecord]
    public let deletedIds: [UUID]
    public let newAnchorData: Data?
    public let rawCount: Int

    public init(
        workouts: [HealthKitWorkoutRecord],
        deletedIds: [UUID] = [],
        newAnchorData: Data?,
        rawCount: Int? = nil
    ) {
        self.workouts = workouts
        self.deletedIds = deletedIds
        self.newAnchorData = newAnchorData
        self.rawCount = rawCount ?? (workouts.count + deletedIds.count)
    }
}

public struct HealthKitRouteRef: Equatable, Sendable {
    public let id: UUID
    public let startDate: Date
    public let endDate: Date

    public init(id: UUID, startDate: Date, endDate: Date) {
        self.id = id
        self.startDate = startDate
        self.endDate = endDate
    }
}

public struct HealthKitAnchoredRoutesPage: Equatable, Sendable {
    public let routes: [HealthKitRouteRef]
    public let newAnchorData: Data?
    public let rawCount: Int

    public init(routes: [HealthKitRouteRef], newAnchorData: Data?, rawCount: Int? = nil) {
        self.routes = routes
        self.newAnchorData = newAnchorData
        self.rawCount = rawCount ?? routes.count
    }
}

/// Runs between the individual HealthKit queries of one read and throws to stop it (session ended, consent withdrawn).
public typealias HealthKitReadCheckpoint = @Sendable () async throws -> Void

/// Protocol abstraction over `HKHealthStore` so HealthKit import logic is fully unit-testable.
public protocol HealthKitStoreProtocol: Sendable {
    func restingRates(since: Date?, before: Date, checkpoint: HealthKitReadCheckpoint) async throws -> [String: Double]
    func preferredHeartRateZones() async -> [Double]?
    var isAvailable: Bool { get }
    func authorizationState() async -> HealthKitAuthorizationState
    func requestAuthorization() async throws
    func anchoredWorkouts(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredWorkoutsPage
    func anchoredRoutes(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredRoutesPage
    func workout(by id: UUID) async throws -> HealthKitWorkoutRecord?
    /// Reads a workout's route and quantity samples. `checkpoint` runs between the individual HealthKit queries and
    /// throws to stop reading, e.g. when the session ended or health-data consent was withdrawn meanwhile.
    func samples(
        for workout: HealthKitWorkoutRecord,
        checkpoint: @escaping HealthKitReadCheckpoint
    ) async throws -> HealthKitWorkoutSamples
    /// One page of new and deleted VO2max samples after `anchor`.
    func anchoredVo2max(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredVo2maxPage
}

extension HealthKitStoreProtocol {
    /// A store without VO2max samples (e.g. a simulator stand-in) reports none.
    public func anchoredVo2max(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredVo2maxPage {
        HealthKitAnchoredVo2maxPage(samples: [], newAnchorData: anchor)
    }

    public func samples(for workout: HealthKitWorkoutRecord) async throws -> HealthKitWorkoutSamples {
        try await samples(for: workout, checkpoint: {})
    }
}
