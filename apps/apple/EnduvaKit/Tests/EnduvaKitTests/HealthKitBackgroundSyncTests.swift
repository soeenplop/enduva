import Foundation
import Testing

@testable import EnduvaKit

/// Stands in for HealthKit's observer query and background-delivery registration.
private final class MockBackgroundDelivery: HealthKitBackgroundDelivering, @unchecked Sendable {
    private let lock = NSLock()
    private var handlers: [@Sendable (@escaping @Sendable () -> Void) -> Void] = []
    private var calls: [Bool] = []
    private var disableWaiters: [CheckedContinuation<Void, Never>] = []

    var observerCount: Int { lock.withLock { handlers.count } }
    var deliveryCalls: [Bool] { lock.withLock { calls } }

    func observeWorkouts(_ onChange: @escaping @Sendable (@escaping @Sendable () -> Void) -> Void) {
        lock.withLock { handlers.append(onChange) }
    }

    func setBackgroundDelivery(enabled: Bool) async throws {
        let waiters = lock.withLock {
            calls.append(enabled)
            guard !enabled else { return [CheckedContinuation<Void, Never>]() }
            defer { disableWaiters = [] }
            return disableWaiters
        }
        waiters.forEach { $0.resume() }
    }

    /// Returns once background delivery was asked to stop: deregistration runs after HealthKit's completion handler.
    func disableRequested() async {
        await withCheckedContinuation { continuation in
            let done = lock.withLock {
                if calls.contains(false) { return true }
                disableWaiters.append(continuation)
                return false
            }
            if done { continuation.resume() }
        }
    }

    /// Reports a workout change like HealthKit does and returns once the completion handler was called.
    func fireChange() async {
        guard let handler = lock.withLock({ handlers.first }) else {
            Issue.record("no observer registered")
            return
        }
        await withCheckedContinuation { continuation in
            handler { continuation.resume() }
        }
    }
}

/// The statuses the import passes returned, in order.
private final class StatusLog: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [HealthKitCatchUpStatus] = []
    var statuses: [HealthKitCatchUpStatus] { lock.withLock { entries } }
    func append(_ status: HealthKitCatchUpStatus) { lock.withLock { entries.append(status) } }
}

private final class Flag: @unchecked Sendable {
    private let lock = NSLock()
    private var current: Bool
    init(_ value: Bool) { current = value }
    var value: Bool { lock.withLock { current } }
    func set(_ value: Bool) { lock.withLock { current = value } }
}

private struct Fixture {
    let sync: HealthKitBackgroundSync
    let delivery: MockBackgroundDelivery
    let store: MockHealthKitStore
    let server: FakeSyncServer
    let engine: SyncEngine
    let streams: MockActivityStreamTransport
    let consent: Flag
    let signedIn: Flag
    let statuses: StatusLog
}

@Suite struct HealthKitBackgroundSyncTests {
    private let now = Date(timeIntervalSince1970: 1_800_200_000)

    /// A background sync whose observer runs the real importer's catch-up on in-memory HealthKit, sync and streams.
    /// `consentReadFails` makes the server consent refresh fail, like a lost connection.
    private func makeFixture(consent: Bool = true, signedIn: Bool = true, consentReadFails: Bool = false) throws
        -> Fixture
    {
        let server = FakeSyncServer()
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { now })
        let store = MockHealthKitStore(authState: .requested)
        let streams = MockActivityStreamTransport()
        let consentFlag = Flag(consent)
        let sessionFlag = Flag(signedIn)
        let importer = HealthKitImporter(
            healthStore: store, syncEngine: engine, streamTransport: streams,
            stateStore: InMemoryHealthKitImportStateStore(), hasHealthDataConsent: { consentFlag.value },
            refreshHealthDataConsent: {
                if consentReadFails { throw URLError(.notConnectedToInternet) }
                return consentFlag.value
            },
            isSessionActive: { sessionFlag.value }, now: { now })
        let delivery = MockBackgroundDelivery()
        let sync = HealthKitBackgroundSync(delivery: delivery)
        let statuses = StatusLog()
        sync.start {
            let status = await importer.catchUp().status
            statuses.append(status)
            return status
        }
        return Fixture(
            sync: sync, delivery: delivery, store: store, server: server, engine: engine, streams: streams,
            consent: consentFlag, signedIn: sessionFlag, statuses: statuses)
    }

    private func addRun(to store: MockHealthKitStore) async -> UUID {
        let id = UUID()
        let start = now.addingTimeInterval(-3600)
        await store.addWorkout(
            HealthKitWorkoutRecord(
                id: id, sportKind: .running, isIndoor: false, startedAt: start,
                endedAt: start.addingTimeInterval(1800), activeDurationS: 1800, timeZoneIdentifier: "Europe/Berlin",
                totalDistanceM: 5000, totalEnergyKcal: 360, deviceName: "Apple Watch"),
            samples: HealthKitWorkoutSamples(
                heartRateBpm: [HealthKitQuantityPoint(startDate: start.addingTimeInterval(60), value: 150)]))
        return id
    }

    @Test func changeImportsAndUploadsTheNewWorkoutThenCompletes() async throws {
        let fixture = try makeFixture()
        _ = await addRun(to: fixture.store)

        await fixture.delivery.fireChange()

        let items = try await fixture.engine.items(ActivityEntity.self)
        #expect(items.count == 1 && items.allSatisfy { !$0.pending })
        #expect(await fixture.streams.uploads.count == 1)
        #expect(fixture.delivery.deliveryCalls.isEmpty)
    }

    @Test func failedUploadCompletesAndTheNextChangeRetries() async throws {
        let fixture = try makeFixture()
        _ = await addRun(to: fixture.store)
        await fixture.server.setOffline(true)

        await fixture.delivery.fireChange()
        // Stored in the outbox with the anchor past it: nothing is lost, nothing reached the server.
        #expect(try await fixture.engine.items(ActivityEntity.self).map(\.pending) == [true])
        #expect(await fixture.streams.uploads.isEmpty)

        await fixture.server.setOffline(false)
        await fixture.delivery.fireChange()
        #expect(try await fixture.engine.items(ActivityEntity.self).map(\.pending) == [false])
        #expect(await fixture.streams.uploads.count == 1)
    }

    @Test func withoutConsentCompletesWithoutReadingAndStopsDelivery() async throws {
        let fixture = try makeFixture(consent: false)
        _ = await addRun(to: fixture.store)

        await fixture.delivery.fireChange()

        #expect(await fixture.store.anchoredWorkoutsCallCount == 0)
        #expect(try await fixture.engine.items(ActivityEntity.self).isEmpty)
        await fixture.delivery.disableRequested()
        #expect(fixture.delivery.deliveryCalls == [false])
    }

    @Test func unverifiableConsentCompletesWithoutReadingAndKeepsDelivery() async throws {
        let fixture = try makeFixture(consentReadFails: true)
        await fixture.sync.enableIfAllowed(authorization: .requested, hasConsent: true)
        _ = await addRun(to: fixture.store)

        await fixture.delivery.fireChange()

        #expect(await fixture.store.anchoredWorkoutsCallCount == 0)
        #expect(try await fixture.engine.items(ActivityEntity.self).isEmpty)
        #expect(await fixture.streams.uploads.isEmpty)
        #expect(fixture.statuses.statuses == [.offline])
        #expect(fixture.delivery.deliveryCalls == [true])
    }

    @Test func signedOutCompletesWithoutReadingAndStopsDelivery() async throws {
        let fixture = try makeFixture(signedIn: false)
        _ = await addRun(to: fixture.store)

        await fixture.delivery.fireChange()

        #expect(await fixture.store.anchoredWorkoutsCallCount == 0)
        await fixture.delivery.disableRequested()
        #expect(fixture.delivery.deliveryCalls == [false])
    }

    @Test func slowWorkStillCompletesAfterTheTimeout() async {
        let delivery = MockBackgroundDelivery()
        let sync = HealthKitBackgroundSync(delivery: delivery, timeout: .milliseconds(50))
        sync.start {
            try? await Task.sleep(for: .seconds(60))
            return .completed
        }
        await delivery.fireChange()
        #expect(delivery.deliveryCalls.isEmpty)
    }

    @Test func registersTheObserverOnce() {
        let delivery = MockBackgroundDelivery()
        let sync = HealthKitBackgroundSync(delivery: delivery)
        sync.start { nil }
        sync.start { nil }
        #expect(delivery.observerCount == 1)
    }

    @Test func enablesOnlyAfterAuthorizationAndConsentAndDisablesAgain() async {
        let delivery = MockBackgroundDelivery()
        let sync = HealthKitBackgroundSync(delivery: delivery)

        await sync.enableIfAllowed(authorization: .notRequested, hasConsent: true)
        await sync.enableIfAllowed(authorization: .requested, hasConsent: false)
        await sync.enableIfAllowed(authorization: .unavailable, hasConsent: true)
        #expect(delivery.deliveryCalls.isEmpty)

        await sync.enableIfAllowed(authorization: .requested, hasConsent: true)
        await sync.enableIfAllowed(authorization: .requested, hasConsent: true)
        #expect(delivery.deliveryCalls == [true])

        await sync.disable()
        #expect(delivery.deliveryCalls == [true, false])
    }
}
