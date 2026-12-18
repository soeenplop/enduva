import Foundation

public enum HealthKitImportError: Error, Equatable, Sendable {
    /// Active GDPR `health_data` consent is required before accessing or importing HealthKit data.
    case consentRequired
    /// HealthKit is not available on this device.
    case unavailable
    /// The bound auth session ended or switched accounts.
    case sessionEnded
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
    /// Reads consent from the server; throws when it can't be verified (e.g. offline), which blocks the pass as
    /// `.offline` rather than reporting a withdrawal.
    let refreshHealthDataConsent: (@Sendable () async throws -> Bool)?
    let isSessionActive: @Sendable () async -> Bool
    let zoneSource: APIThresholdsSource?
    let options: HealthKitImportOptions
    let now: @Sendable () -> Date
    var runningCatchUp: Task<HealthKitCatchUpReport, Never>?
    var invalidated = false
    private var refreshingZones = false
    private var zonesPending = false

    public init(
        healthStore: any HealthKitStoreProtocol,
        syncEngine: SyncEngine,
        streamTransport: any ActivityStreamTransport,
        stateStore: any HealthKitImportStateStore,
        hasHealthDataConsent: @escaping @Sendable () async -> Bool,
        refreshHealthDataConsent: (@Sendable () async throws -> Bool)? = nil,
        isSessionActive: @escaping @Sendable () async -> Bool = { true },
        zoneSource: APIThresholdsSource? = nil,
        options: HealthKitImportOptions = HealthKitImportOptions(),
        now: @escaping @Sendable () -> Date = Date.init
    ) {
        self.healthStore = healthStore
        self.syncEngine = syncEngine
        self.streamTransport = streamTransport
        self.stateStore = stateStore
        self.hasHealthDataConsent = hasHealthDataConsent
        self.refreshHealthDataConsent = refreshHealthDataConsent
        self.isSessionActive = isSessionActive
        self.zoneSource = zoneSource
        self.options = options
        self.now = now
    }

    /// Cancels any in-flight catch-up and sync work and permanently prevents this importer from issuing further reads,
    /// writes, or uploads (called on sign-out or account switch).
    public func invalidate() async {
        invalidated = true
        runningCatchUp?.cancel()
        runningCatchUp = nil
        await syncEngine.cancelRunningSync()
    }

    public func authorizationState() async -> HealthKitAuthorizationState {
        await healthStore.authorizationState()
    }

    /// Presents the OS HealthKit authorization sheet only after verifying active GDPR `health_data` consent.
    public func requestAuthorization() async throws -> HealthKitAuthorizationState {
        guard !invalidated, await isSessionActive() else { throw HealthKitImportError.sessionEnded }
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

    /// Runs a full foreground catch-up pass: refreshes consent, pulls remote activities, imports anchored workout
    /// pages, reconciles late-arriving routes/samples, pushes via `SyncEngine`, and uploads pending gzip streams.
    public func catchUp() async -> HealthKitCatchUpReport {
        if invalidated { return HealthKitCatchUpReport(status: .signedOut) }
        if let runningCatchUp { return await runningCatchUp.value }
        let task = Task { await self.runCatchUp() }
        runningCatchUp = task
        let report = await task.value
        runningCatchUp = nil
        return report
    }

    /// Preference changes must reach the importer even when a workout catch-up is still running.
    public func preferencesDidChange() async {
        await refreshZones(verifyConsent: true)
    }

    /// Serialize reads and writes so an older upload cannot finish after a newer one. A burst of
    /// notifications during a refresh needs just one more read of the latest configuration.
    func refreshZones(verifyConsent: Bool = false) async {
        guard let zoneSource, !invalidated else { return }
        guard !refreshingZones else {
            zonesPending = true
            return
        }
        refreshingZones = true
        defer { refreshingZones = false }
        var verify = verifyConsent
        repeat {
            zonesPending = false
            if verify, await preflightGate(refreshConsent: true) != nil { return }
            verify = true
            do {
                try await HeartRateZoneSync.refresh(
                    read: { await self.healthStore.preferredHeartRateZones() },
                    load: { await zoneSource.load() },
                    check: { try await self.ensureActiveAndConsented() },
                    save: { date, zones in
                        _ = await zoneSource.save(
                            validFrom: date, update: .init(hrZoneBoundaries: zones, appleHealth: true))
                    })
            } catch {
                // A cancelled or no longer consented pass cannot send another reading.
                return
            }
        } while zonesPending && !invalidated
    }

    /// Explicitly re-imports one tracked HealthKit workout (e.g. when checking for a delayed GPS route).
    public func reimport(workoutId: UUID) async -> HealthKitCatchUpReport {
        if let gate = await preflightGate(refreshConsent: true) {
            return HealthKitCatchUpReport(status: gate)
        }
        return await runReimport(workoutId: workoutId)
    }

    func preflightGate(refreshConsent: Bool) async -> HealthKitCatchUpStatus? {
        guard !invalidated, !Task.isCancelled, await isSessionActive() else { return .signedOut }
        guard healthStore.isAvailable else { return .unavailable }
        let consented: Bool
        if refreshConsent, let refreshHealthDataConsent {
            // Unverifiable consent blocks reads and uploads like a missing connection, but isn't a withdrawal.
            guard let refreshed = try? await refreshHealthDataConsent() else { return .offline }
            consented = refreshed
        } else {
            consented = await hasHealthDataConsent()
        }
        guard !invalidated, !Task.isCancelled, await isSessionActive() else { return .signedOut }
        guard consented else { return .consentRequired }
        guard await healthStore.authorizationState() == .requested else { return .permissionRequired }
        return nil
    }

    /// Enforces session validity and active GDPR consent before and after every suspension point.
    func ensureActiveAndConsented() async throws {
        guard !invalidated, !Task.isCancelled, await isSessionActive() else {
            throw HealthKitImportError.sessionEnded
        }
        guard await hasHealthDataConsent() else {
            throw HealthKitImportError.consentRequired
        }
    }
}
