import Foundation

public enum HealthKitImportError: Error, Equatable, Sendable {
    /// Active GDPR `health_data` consent is required before accessing or importing HealthKit data.
    case consentRequired
    /// HealthKit is not available on this device.
    case unavailable
}

public struct HealthKitImportOptions: Equatable, Sendable {
    /// Workouts or routes fetched per anchored-query page.
    public let pageSize: Int
    /// Maximum safety pages per catch-up pass to prevent infinite loops on misbehaving stores.
    public let maxPages: Int
    /// Window for re-checking imported workouts that are still missing an expected route or HR samples.
    public let lateArrivalLookbackS: TimeInterval
    /// Window for re-checking recently completed workouts in case Apple Watch is still flushing samples.
    public let recentRefreshWindowS: TimeInterval
    /// Whether `HKWorkoutActivityType.walking` should be mapped to `.hike` (`subType: "walking"`).
    public let includeWalkingAsHike: Bool

    public init(
        pageSize: Int = 50,
        maxPages: Int = 200,
        lateArrivalLookbackS: TimeInterval = 7 * 24 * 60 * 60,
        recentRefreshWindowS: TimeInterval = 48 * 60 * 60,
        includeWalkingAsHike: Bool = false
    ) {
        self.pageSize = max(1, pageSize)
        self.maxPages = max(1, maxPages)
        self.lateArrivalLookbackS = max(0, lateArrivalLookbackS)
        self.recentRefreshWindowS = max(0, recentRefreshWindowS)
        self.includeWalkingAsHike = includeWalkingAsHike
    }
}

public enum HealthKitCatchUpStatus: Equatable, Sendable {
    case completed
    case offline
    case consentRequired
    case permissionRequired
    case unavailable
    case signedOut
    case failed
}

public struct HealthKitCatchUpReport: Equatable, Sendable {
    public let status: HealthKitCatchUpStatus
    public let importedCount: Int
    public let updatedCount: Int
    public let streamsUploaded: Int
    public let pendingRouteCount: Int

    public init(
        status: HealthKitCatchUpStatus,
        importedCount: Int = 0,
        updatedCount: Int = 0,
        streamsUploaded: Int = 0,
        pendingRouteCount: Int = 0
    ) {
        self.status = status
        self.importedCount = importedCount
        self.updatedCount = updatedCount
        self.streamsUploaded = streamsUploaded
        self.pendingRouteCount = pendingRouteCount
    }
}

/// Orchestrates HealthKit permissions, paginated anchored-query import, foreground catch-up, late-arriving route and
/// sample re-imports, offline-first activity sync, and gzip stream uploads.
public actor HealthKitImporter {
    let healthStore: any HealthKitStoreProtocol
    let syncEngine: SyncEngine
    let streamTransport: any ActivityStreamTransport
    let stateStore: any HealthKitImportStateStore
    let hasHealthDataConsent: @Sendable () async -> Bool
    let options: HealthKitImportOptions
    let now: @Sendable () -> Date
    var runningCatchUp: Task<HealthKitCatchUpReport, Never>?

    public init(
        healthStore: any HealthKitStoreProtocol,
        syncEngine: SyncEngine,
        streamTransport: any ActivityStreamTransport,
        stateStore: any HealthKitImportStateStore,
        hasHealthDataConsent: @escaping @Sendable () async -> Bool,
        options: HealthKitImportOptions = HealthKitImportOptions(),
        now: @escaping @Sendable () -> Date = Date.init
    ) {
        self.healthStore = healthStore
        self.syncEngine = syncEngine
        self.streamTransport = streamTransport
        self.stateStore = stateStore
        self.hasHealthDataConsent = hasHealthDataConsent
        self.options = options
        self.now = now
    }

    public func authorizationState() async -> HealthKitAuthorizationState {
        await healthStore.authorizationState()
    }

    /// Presents the OS HealthKit authorization sheet only after verifying active GDPR `health_data` consent.
    public func requestAuthorization() async throws -> HealthKitAuthorizationState {
        guard healthStore.isAvailable else { throw HealthKitImportError.unavailable }
        guard await hasHealthDataConsent() else { throw HealthKitImportError.consentRequired }
        try await healthStore.requestAuthorization()
        return await healthStore.authorizationState()
    }

    /// Returns tracked HealthKit workouts newest first for status display.
    public func importedWorkouts() throws -> [ImportedWorkoutState] {
        try stateStore.load().importedWorkouts.values.sorted { $0.startedAt > $1.startedAt }
    }

    public func lastCatchUpDate() throws -> Date? {
        try stateStore.load().lastCatchUpAt
    }

    /// Runs a full foreground catch-up pass: anchored workout pages, anchored route updates + late-arrival re-checks,
    /// activity sync push/pull, and pending gzip stream uploads. Concurrent calls join the in-flight pass.
    public func catchUp() async -> HealthKitCatchUpReport {
        if let runningCatchUp { return await runningCatchUp.value }
        let task = Task { await self.runCatchUp() }
        runningCatchUp = task
        let report = await task.value
        runningCatchUp = nil
        return report
    }

    /// Explicitly re-imports one tracked HealthKit workout (e.g. when checking for a delayed GPS route).
    public func reimport(workoutId: UUID) async -> HealthKitCatchUpReport {
        guard let gate = await preflightGate() else {
            return await runReimport(workoutId: workoutId)
        }
        return HealthKitCatchUpReport(status: gate)
    }

    func preflightGate() async -> HealthKitCatchUpStatus? {
        guard healthStore.isAvailable else { return .unavailable }
        guard await hasHealthDataConsent() else { return .consentRequired }
        guard await healthStore.authorizationState() == .requested else { return .permissionRequired }
        return nil
    }
}
