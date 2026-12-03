import Foundation
import os

/// Only outcomes: never workout ids or other health data.
private let log = Logger(subsystem: "de.enduva", category: "healthkit-background")

/// HealthKit's background delivery of new workouts: an observer query that wakes the app, and the registration that
/// lets HealthKit do so while the app isn't running.
public protocol HealthKitBackgroundDelivering: Sendable {
    /// Starts a long-running observer query for workout changes. `onChange` runs on every change and gets HealthKit's
    /// completion handler, which must be called exactly once.
    func observeWorkouts(_ onChange: @escaping @Sendable (_ completion: @escaping @Sendable () -> Void) -> Void)
    /// Asks HealthKit to launch the app in the background for new workouts, or stops it.
    func setBackgroundDelivery(enabled: Bool) async throws
}

/// Runs the incremental HealthKit import when HealthKit reports new workouts, in the foreground or after a background
/// launch (task 1.3b), and keeps HealthKit's background delivery registered only while it may be used: after HealthKit
/// authorization with active health-data consent, never after sign-out or a withdrawal.
///
/// Retrying needs no own queue: the work is the regular catch-up, whose anchors only move past workouts stored in the
/// sync outbox, so a failed upload is sent by the next callback or foreground catch-up.
public actor HealthKitBackgroundSync {
    /// One import pass. Returns its status, or `nil` when it was skipped (no session, no consent, already running).
    public typealias Work = @Sendable () async -> HealthKitCatchUpStatus?

    private let delivery: any HealthKitBackgroundDelivering
    private let timeout: Duration
    private let started = OSAllocatedUnfairLock(initialState: false)
    /// What this process last registered, `nil` when unknown (a fresh launch or a failed call).
    private var deliveryEnabled: Bool?

    /// `timeout` bounds how long HealthKit waits for the completion handler; the work itself may go on afterwards.
    public init(delivery: any HealthKitBackgroundDelivering, timeout: Duration = .seconds(20)) {
        self.delivery = delivery
        self.timeout = timeout
    }

    /// Registers the workout observer. Call once, early during app launch, so a background launch for new workouts
    /// finds it. Later calls do nothing.
    nonisolated public func start(work: @escaping Work) {
        let first = started.withLock { started in
            defer { started = true }
            return !started
        }
        guard first else { return }
        delivery.observeWorkouts { completion in
            Task { await self.handleChange(work: work, completion: completion) }
        }
    }

    /// Enables background delivery once HealthKit access was requested and health-data consent is active.
    public func enableIfAllowed(authorization: HealthKitAuthorizationState, hasConsent: Bool) async {
        guard authorization == .requested, hasConsent else { return }
        await setDelivery(true)
    }

    /// Stops background delivery, e.g. on sign-out or when health-data consent was withdrawn.
    public func disable() async {
        await setDelivery(false)
    }

    /// Runs one import for a change and calls `completion` once it finished or `timeout` passed, whichever comes first.
    /// A pass that found the session ended or consent withdrawn then stops background delivery.
    func handleChange(work: @escaping Work, completion: @Sendable () -> Void) async {
        let status = await Self.run(work, timeout: timeout)
        completion()
        switch status {
        case .signedOut, .consentRequired:
            await disable()
        case .completed, .offline, .failed, .permissionRequired, .unavailable, nil:
            break
        }
    }

    private func setDelivery(_ enabled: Bool) async {
        guard deliveryEnabled != enabled else { return }
        deliveryEnabled = enabled
        do {
            try await delivery.setBackgroundDelivery(enabled: enabled)
        } catch {
            deliveryEnabled = nil
            log.error("background delivery change failed")
        }
    }

    /// The work's status, or `nil` once `timeout` passed first.
    private static func run(_ work: @escaping Work, timeout: Duration) async -> HealthKitCatchUpStatus? {
        await withCheckedContinuation { continuation in
            let resumed = OSAllocatedUnfairLock(initialState: false)
            let finish: @Sendable (HealthKitCatchUpStatus?) -> Void = { status in
                let first = resumed.withLock { resumed in
                    defer { resumed = true }
                    return !resumed
                }
                if first { continuation.resume(returning: status) }
            }
            Task { finish(await work()) }
            Task {
                try? await Task.sleep(for: timeout)
                finish(nil)
            }
        }
    }
}
