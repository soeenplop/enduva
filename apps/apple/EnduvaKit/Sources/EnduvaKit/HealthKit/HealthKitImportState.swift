import Foundation

/// Route state of an imported HealthKit workout, surfaced in the import UI.
public enum ImportedRouteStatus: Equatable, Sendable {
    /// GPS route was imported.
    case imported
    /// Outdoor workout whose GPS route has not arrived in Apple Health yet (will update on catch-up).
    case delayed
    /// Indoor or pool workout where no GPS route is expected.
    case notExpected
}

/// Persisted tracking record for one imported HealthKit workout, enabling deduplication, late-arriving sample/route
/// detection, and retry of pending stream uploads.
public struct ImportedWorkoutState: Codable, Equatable, Identifiable, Sendable {
    public var id: UUID { workoutId }
    public let workoutId: UUID
    public var activityId: UUID
    public var sport: ActivitySport
    public var startedAt: Date
    public var endedAt: Date
    public var distanceM: Double?
    public var isIndoor: Bool
    public var expectedRoute: Bool
    public var hasRoute: Bool
    public var hasHeartRate: Bool
    public var routePointCount: Int
    public var heartRateSampleCount: Int
    public var streamFingerprint: String?
    public var streamUploaded: Bool
    /// True once the activity has been confirmed live on the server (distinguishes discarded creates from tombstones).
    public var confirmedOnServer: Bool
    /// True for an adopted server activity: every replacement upload first checks the current server stream metadata.
    public var needsRemoteStreamCheck: Bool
    public var importedAt: Date
    public var lastCheckedAt: Date

    public var routeStatus: ImportedRouteStatus {
        if hasRoute { return .imported }
        return expectedRoute ? .delayed : .notExpected
    }

    public init(
        workoutId: UUID,
        activityId: UUID,
        sport: ActivitySport,
        startedAt: Date,
        endedAt: Date,
        distanceM: Double?,
        isIndoor: Bool,
        expectedRoute: Bool,
        hasRoute: Bool,
        hasHeartRate: Bool,
        routePointCount: Int,
        heartRateSampleCount: Int,
        streamFingerprint: String?,
        streamUploaded: Bool,
        confirmedOnServer: Bool = false,
        needsRemoteStreamCheck: Bool = false,
        importedAt: Date,
        lastCheckedAt: Date
    ) {
        self.workoutId = workoutId
        self.activityId = activityId
        self.sport = sport
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.distanceM = distanceM
        self.isIndoor = isIndoor
        self.expectedRoute = expectedRoute
        self.hasRoute = hasRoute
        self.hasHeartRate = hasHeartRate
        self.routePointCount = routePointCount
        self.heartRateSampleCount = heartRateSampleCount
        self.streamFingerprint = streamFingerprint
        self.streamUploaded = streamUploaded
        self.confirmedOnServer = confirmedOnServer
        self.needsRemoteStreamCheck = needsRemoteStreamCheck
        self.importedAt = importedAt
        self.lastCheckedAt = lastCheckedAt
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        workoutId = try container.decode(UUID.self, forKey: .workoutId)
        activityId = try container.decode(UUID.self, forKey: .activityId)
        sport = try container.decode(ActivitySport.self, forKey: .sport)
        startedAt = try container.decode(Date.self, forKey: .startedAt)
        endedAt = try container.decode(Date.self, forKey: .endedAt)
        distanceM = try container.decodeIfPresent(Double.self, forKey: .distanceM)
        isIndoor = try container.decode(Bool.self, forKey: .isIndoor)
        expectedRoute = try container.decode(Bool.self, forKey: .expectedRoute)
        hasRoute = try container.decode(Bool.self, forKey: .hasRoute)
        hasHeartRate = try container.decode(Bool.self, forKey: .hasHeartRate)
        routePointCount = try container.decode(Int.self, forKey: .routePointCount)
        heartRateSampleCount = try container.decode(Int.self, forKey: .heartRateSampleCount)
        streamFingerprint = try container.decodeIfPresent(String.self, forKey: .streamFingerprint)
        streamUploaded = try container.decode(Bool.self, forKey: .streamUploaded)
        confirmedOnServer = try container.decodeIfPresent(Bool.self, forKey: .confirmedOnServer) ?? false
        needsRemoteStreamCheck = try container.decodeIfPresent(Bool.self, forKey: .needsRemoteStreamCheck) ?? false
        importedAt = try container.decode(Date.self, forKey: .importedAt)
        lastCheckedAt = try container.decode(Date.self, forKey: .lastCheckedAt)
    }
}

/// Per-account persisted HealthKit import state: anchored query tokens, tracked workouts, and durable pending queues.
public struct HealthKitImportState: Codable, Equatable, Sendable {
    public var workoutAnchorData: Data?
    public var routeAnchorData: Data?
    /// The anchored `vo2Max` query's position (task 1.13b).
    public var vo2maxAnchorData: Data?
    public var importedWorkouts: [UUID: ImportedWorkoutState]
    /// Workouts matched by an anchored route page, or all after a raised samples version, whose refresh has not finished yet (survives crashes/failures).
    public var pendingRouteWorkoutIds: Set<UUID>
    /// Workouts whose unconfirmed create was rejected (e.g. `consent_required`) and should be retried on next catch-up.
    public var pendingRetryWorkoutIds: Set<UUID>
    public var restingSync: Date?
    public var lastCatchUpAt: Date?
    /// Version of the workout types the import maps. Raising it rescans every HealthKit workout once for the types
    /// added since (`HealthKitImporter.backfillAddedWorkoutTypes`): 1 brought in other sports (padel, tennis, HIIT …,
    /// issue #645), which earlier versions skipped.
    public static let currentWorkoutTypesVersion = 1

    /// The workout types version whose backfill finished: 0 for state saved before it, current for a new state (its
    /// first import reads every workout anyway).
    public var workoutTypesVersion: Int
    /// The backfill pass's own workout anchor while it runs.
    public var backfillAnchorData: Data?

    /// Version of how the import reads a workout's samples. Raising it re-reads every imported workout once and uploads
    /// the streams that changed: 1 expands HealthKit's condensed series samples (issue #707).
    public static let currentSamplesVersion = 1
    /// The samples version the imported workouts were read or queued for: 0 for state saved before it.
    public var samplesVersion: Int

    public init(
        workoutAnchorData: Data? = nil,
        routeAnchorData: Data? = nil,
        vo2maxAnchorData: Data? = nil,
        importedWorkouts: [UUID: ImportedWorkoutState] = [:],
        pendingRouteWorkoutIds: Set<UUID> = [],
        pendingRetryWorkoutIds: Set<UUID> = [],
        lastCatchUpAt: Date? = nil,
        workoutTypesVersion: Int = HealthKitImportState.currentWorkoutTypesVersion,
        backfillAnchorData: Data? = nil,
        samplesVersion: Int = HealthKitImportState.currentSamplesVersion
    ) {
        self.workoutAnchorData = workoutAnchorData
        self.routeAnchorData = routeAnchorData
        self.vo2maxAnchorData = vo2maxAnchorData
        self.importedWorkouts = importedWorkouts
        self.pendingRouteWorkoutIds = pendingRouteWorkoutIds
        self.pendingRetryWorkoutIds = pendingRetryWorkoutIds
        self.lastCatchUpAt = lastCatchUpAt
        self.workoutTypesVersion = workoutTypesVersion
        self.backfillAnchorData = backfillAnchorData
        self.samplesVersion = samplesVersion
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        workoutAnchorData = try container.decodeIfPresent(Data.self, forKey: .workoutAnchorData)
        routeAnchorData = try container.decodeIfPresent(Data.self, forKey: .routeAnchorData)
        vo2maxAnchorData = try container.decodeIfPresent(Data.self, forKey: .vo2maxAnchorData)
        importedWorkouts =
            try container.decodeIfPresent([UUID: ImportedWorkoutState].self, forKey: .importedWorkouts)
            ?? [:]
        pendingRouteWorkoutIds =
            try container.decodeIfPresent(Set<UUID>.self, forKey: .pendingRouteWorkoutIds) ?? []
        pendingRetryWorkoutIds =
            try container.decodeIfPresent(Set<UUID>.self, forKey: .pendingRetryWorkoutIds) ?? []
        restingSync = try container.decodeIfPresent(Date.self, forKey: .restingSync)
        lastCatchUpAt = try container.decodeIfPresent(Date.self, forKey: .lastCatchUpAt)
        workoutTypesVersion = try container.decodeIfPresent(Int.self, forKey: .workoutTypesVersion) ?? 0
        backfillAnchorData = try container.decodeIfPresent(Data.self, forKey: .backfillAnchorData)
        samplesVersion = try container.decodeIfPresent(Int.self, forKey: .samplesVersion) ?? 0
    }
}

/// Persistence seam for `HealthKitImportState`, isolated per signed-in account.
public protocol HealthKitImportStateStore: Sendable {
    func load() throws -> HealthKitImportState
    func save(_ state: HealthKitImportState) throws
    func clear() throws
}

/// File-backed per-account state store in Application Support alongside `SyncEngine`'s store.
public struct FileHealthKitImportStateStore: HealthKitImportStateStore {
    private let fileURL: URL

    public init(account: UUID) throws {
        self.fileURL = try Self.storeURL(account)
    }

    public init(fileURL: URL) {
        self.fileURL = fileURL
    }

    public func load() throws -> HealthKitImportState {
        guard FileManager.default.fileExists(atPath: fileURL.path) else {
            return HealthKitImportState()
        }
        let data = try Data(contentsOf: fileURL)
        return try JSONDecoder().decode(HealthKitImportState.self, from: data)
    }

    public func save(_ state: HealthKitImportState) throws {
        try FileManager.default.createDirectory(
            at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(state)
        try data.write(to: fileURL, options: .atomic)
    }

    public func clear() throws {
        if FileManager.default.fileExists(atPath: fileURL.path) {
            try FileManager.default.removeItem(at: fileURL)
        }
    }

    public static func deleteStore(account: UUID) throws {
        let url = try storeURL(account)
        if FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
        }
    }

    static func storeURL(_ account: UUID) throws -> URL {
        try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
        )
        .appending(path: "HealthKitImport/\(account.uuidString.lowercased()).json")
    }
}

/// In-memory state store for unit tests and previews.
public final class InMemoryHealthKitImportStateStore: HealthKitImportStateStore, @unchecked Sendable {
    private let lock = NSLock()
    private var state: HealthKitImportState

    public init(_ initial: HealthKitImportState = HealthKitImportState()) {
        self.state = initial
    }

    public func load() throws -> HealthKitImportState { lock.withLock { state } }
    public func save(_ newState: HealthKitImportState) throws { lock.withLock { state = newState } }
    public func clear() throws { lock.withLock { state = HealthKitImportState() } }
}
