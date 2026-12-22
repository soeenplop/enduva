import Foundation

@testable import EnduvaKit

/// In-memory `HealthKitStoreProtocol` supporting anchored-query pagination, late-arriving routes/samples, and
/// programmable suspension/fault injection for concurrency and failure tests.
actor MockHealthKitStore: HealthKitStoreProtocol {
    nonisolated let isAvailable: Bool
    private var onRestingAuthorization: (@Sendable () async -> Void)?
    private(set) var restingReads = 0
    func setRestingAuthorization(_ callback: @escaping @Sendable () async -> Void) { onRestingAuthorization = callback }
    private var resting: [String: Double] = [:]
    func setResting(_ values: [String: Double]) { resting = values }
    func restingRates(since: Date?, before: Date, checkpoint: HealthKitReadCheckpoint) async throws -> [String: Double]
    {
        await onRestingAuthorization?()
        try await checkpoint()
        restingReads += 1
        return resting
    }
    private var preference: [Double]?
    func setZones(_ zones: [Double]) { preference = zones }
    func preferredHeartRateZones() async -> [Double]? { preference }
    private var authState: HealthKitAuthorizationState
    private(set) var requestAuthorizationCount = 0
    private(set) var anchoredWorkoutsCallCount = 0
    private(set) var anchoredRoutesCallCount = 0
    private(set) var followUpSampleQueryCount = 0

    private var workouts: [HealthKitWorkoutRecord] = []
    private var routes: [HealthKitRouteRef] = []
    /// VO2max changes in HealthKit's order: a sample, or the id of a deleted one.
    private var vo2maxChanges: [Vo2maxChange] = []
    enum Vo2maxChange: Sendable {
        case added(HealthKitVo2maxSample)
        case deleted(UUID)
    }
    private var samplesByWorkout: [UUID: HealthKitWorkoutSamples] = [:]
    private var failNextWorkoutLookup = false
    private var onSamplesFetch: (@Sendable () async -> Void)?

    init(isAvailable: Bool = true, authState: HealthKitAuthorizationState = .requested) {
        self.isAvailable = isAvailable
        self.authState = authState
    }

    func setAuthState(_ state: HealthKitAuthorizationState) { authState = state }
    func setFailNextWorkoutLookup(_ fail: Bool) { failNextWorkoutLookup = fail }
    /// Models workout read access turned off: HealthKit then answers anchored queries with empty pages.
    private var workoutsHidden = false
    func setWorkoutsHidden(_ hidden: Bool) { workoutsHidden = hidden }
    /// Read access off with Enduva's own workouts still visible: HealthKit hides only other apps' workouts.
    private var otherAppsHidden = false
    func setOtherAppsHidden(_ hidden: Bool) { otherAppsHidden = hidden }
    func setOnSamplesFetch(_ hook: (@Sendable () async -> Void)?) { onSamplesFetch = hook }

    func addWorkout(_ record: HealthKitWorkoutRecord, samples: HealthKitWorkoutSamples = .empty) {
        if let index = workouts.firstIndex(where: { $0.id == record.id }) {
            workouts[index] = record
        } else {
            workouts.append(record)
        }
        samplesByWorkout[record.id] = samples
    }

    func updateSamples(for workoutId: UUID, samples: HealthKitWorkoutSamples, routeRef: HealthKitRouteRef? = nil) {
        samplesByWorkout[workoutId] = samples
        if let routeRef { routes.append(routeRef) }
    }

    func authorizationState() async -> HealthKitAuthorizationState { isAvailable ? authState : .unavailable }

    func requestAuthorization() async throws {
        requestAuthorizationCount += 1
        if isAvailable { authState = .requested }
    }

    func anchoredWorkouts(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredWorkoutsPage {
        anchoredWorkoutsCallCount += 1
        let offset = Self.decodeOffset(anchor)
        if workoutsHidden {
            return HealthKitAnchoredWorkoutsPage(workouts: [], newAnchorData: Self.encodeOffset(offset), rawCount: 0)
        }
        let visible = otherAppsHidden ? workouts.filter(\.isEnduvaOriginated) : workouts
        let slice = Array(visible.dropFirst(offset).prefix(limit))
        let nextOffset = offset + slice.count
        return HealthKitAnchoredWorkoutsPage(
            workouts: slice, newAnchorData: Self.encodeOffset(nextOffset), rawCount: slice.count)
    }

    func anchoredRoutes(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredRoutesPage {
        anchoredRoutesCallCount += 1
        let offset = Self.decodeOffset(anchor)
        let slice = Array(routes.dropFirst(offset).prefix(limit))
        let nextOffset = offset + slice.count
        return HealthKitAnchoredRoutesPage(
            routes: slice, newAnchorData: Self.encodeOffset(nextOffset), rawCount: slice.count)
    }

    private var failVo2maxQuery = false
    func setFailVo2maxQuery(_ fail: Bool) { failVo2maxQuery = fail }
    func addVo2max(_ sample: HealthKitVo2maxSample) { vo2maxChanges.append(.added(sample)) }
    func deleteVo2max(_ id: UUID) { vo2maxChanges.append(.deleted(id)) }

    func anchoredVo2max(anchor: Data?, limit: Int) async throws -> HealthKitAnchoredVo2maxPage {
        if failVo2maxQuery { throw URLError(.cannotLoadFromNetwork) }
        let offset = Self.decodeOffset(anchor)
        let slice = Array(vo2maxChanges.dropFirst(offset).prefix(limit))
        var samples: [HealthKitVo2maxSample] = []
        var deleted: [UUID] = []
        for change in slice {
            switch change {
            case .added(let sample): samples.append(sample)
            case .deleted(let id): deleted.append(id)
            }
        }
        return HealthKitAnchoredVo2maxPage(
            samples: samples, deletedIds: deleted, newAnchorData: Self.encodeOffset(offset + slice.count))
    }

    func workout(by id: UUID) async throws -> HealthKitWorkoutRecord? {
        if failNextWorkoutLookup {
            failNextWorkoutLookup = false
            throw URLError(.cannotLoadFromNetwork)
        }
        return workouts.first { $0.id == id }
    }

    /// Models the live store's sequence of queries: the hook suspends the first one, and the checkpoint runs before
    /// the remaining ones are counted in `followUpSampleQueryCount`.
    func samples(
        for workout: HealthKitWorkoutRecord,
        checkpoint: @escaping HealthKitReadCheckpoint
    ) async throws -> HealthKitWorkoutSamples {
        if let hook = onSamplesFetch { await hook() }
        try await checkpoint()
        followUpSampleQueryCount += 1
        return samplesByWorkout[workout.id] ?? .empty
    }

    private static func encodeOffset(_ offset: Int) -> Data { Data("\(offset)".utf8) }

    private static func decodeOffset(_ data: Data?) -> Int {
        guard let data, let text = String(data: data, encoding: .utf8), let value = Int(text) else { return 0 }
        return max(0, value)
    }
}

/// In-memory `ActivityStreamTransport` capturing uploaded stream revisions and exposing mock remote stream metadata.
actor MockActivityStreamTransport: ActivityStreamTransport {
    struct Upload: Sendable {
        let activityId: UUID
        let gzipData: Data
    }

    private(set) var uploads: [Upload] = []
    private var remoteStreams: [UUID: ActivityStreamPayload] = [:]
    private var nextError: ActivityStreamUploadError?
    private var onUpload: (@Sendable () async -> Void)?

    func setNextError(_ error: ActivityStreamUploadError?) { nextError = error }
    func setOnUpload(_ hook: (@Sendable () async -> Void)?) { onUpload = hook }
    func setRemoteStream(_ stream: ActivityStreamPayload?, for activityId: UUID) {
        remoteStreams[activityId] = stream
    }

    func upload(activityId: UUID, gzipData: Data) async throws(ActivityStreamUploadError) {
        if let hook = onUpload { await hook() }
        if let error = nextError { throw error }
        uploads.append(Upload(activityId: activityId, gzipData: gzipData))
        remoteStreams[activityId] = (try? Gzip.decompress(gzipData)).flatMap {
            try? JSONDecoder().decode(ActivityStreamPayload.self, from: $0)
        }
    }

    func existingStream(activityId: UUID) async throws(ActivityStreamUploadError) -> ActivityStreamPayload? {
        if let error = nextError { throw error }
        return remoteStreams[activityId]
    }

    func decodedPayloads(for activityId: UUID) throws -> [ActivityStreamPayload] {
        try uploads
            .filter { $0.activityId == activityId }
            .map { upload in
                let raw = try Gzip.decompress(upload.gzipData)
                return try JSONDecoder().decode(ActivityStreamPayload.self, from: raw)
            }
    }
}
