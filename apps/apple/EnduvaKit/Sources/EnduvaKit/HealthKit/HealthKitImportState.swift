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
    public let activityId: UUID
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
        self.importedAt = importedAt
        self.lastCheckedAt = lastCheckedAt
    }
}

/// Per-account persisted HealthKit import state: anchored query tokens and tracked workouts.
public struct HealthKitImportState: Codable, Equatable, Sendable {
    public var workoutAnchorData: Data?
    public var routeAnchorData: Data?
    public var importedWorkouts: [UUID: ImportedWorkoutState]
    public var lastCatchUpAt: Date?

    public init(
        workoutAnchorData: Data? = nil,
        routeAnchorData: Data? = nil,
        importedWorkouts: [UUID: ImportedWorkoutState] = [:],
        lastCatchUpAt: Date? = nil
    ) {
        self.workoutAnchorData = workoutAnchorData
        self.routeAnchorData = routeAnchorData
        self.importedWorkouts = importedWorkouts
        self.lastCatchUpAt = lastCatchUpAt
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
