import EnduvaKit
import Foundation
import HealthKit

/// What the strength model needs of the Watch for a mirrored workout (task 2.9).
@MainActor
protocol WorkoutMirroring: AnyObject {
    /// A paired Watch with Enduva installed, which a start can wake.
    var isWatchAvailable: Bool { get }
    /// Launches Enduva on the Watch for a strength workout (`startWatchApp`); false when the Watch can't be woken.
    func wakeWatch() async -> Bool
    /// Over the mirrored session's data channel; best effort, nothing while disconnected.
    func send(_ message: MirroredWorkoutMessage) async
    /// Queued with `transferUserInfo`, guaranteed to reach the Watch later (a finish while it is away).
    func queue(_ message: MirroredWorkoutMessage)
}

/// The shared mirror as one signed-in session's strength model holds it (`PhoneWorkoutMirror.bind()`): once that
/// session ends (`reset`), nothing it sends, queues or wakes reaches the Watch, even work that was suspended across the
/// sign-out and resumes under the next account. Checked right before each hand-off to the transport.
@MainActor
final class BoundWorkoutMirror: WorkoutMirroring {
    private let base: any WorkoutMirrorBase
    private let generation: Int

    init(base: any WorkoutMirrorBase) {
        self.base = base
        generation = base.generation
    }

    private var isCurrent: Bool { base.generation == generation }

    var isWatchAvailable: Bool { isCurrent && base.isWatchAvailable }

    func wakeWatch() async -> Bool {
        guard isCurrent else { return false }
        return await base.wakeWatch() && isCurrent
    }

    func send(_ message: MirroredWorkoutMessage) async {
        guard isCurrent else { return }
        await base.send(message)
    }

    func queue(_ message: MirroredWorkoutMessage) {
        guard isCurrent else { return }
        base.queue(message)
    }
}

/// The shared transport behind `BoundWorkoutMirror`; `generation` moves on with every sign-out.
@MainActor
protocol WorkoutMirrorBase: WorkoutMirroring {
    var generation: Int { get }
}

/// The iPhone's end of a mirrored workout: the Watch records the primary `HKWorkoutSession` and the iPhone gets its
/// mirror, whose data channel carries the set changes both ways. The iPhone never saves this workout to Health.
@MainActor
final class PhoneWorkoutMirror: NSObject, WorkoutMirrorBase {
    /// A message from the Watch (its set changes, its finish and Health outcome).
    var onReceive: (MirroredWorkoutMessage) -> Void = { _ in }
    /// The Watch's session connected: the iPhone hands over its workout (and attaches one it started).
    var onConnect: () -> Void = {}

    private let store = HKHealthStore()
    private let watchLink: PhoneWatchLink
    private var session: HKWorkoutSession?
    /// Moves on with every `reset`: a `BoundWorkoutMirror` of an earlier session hands nothing over any more.
    private(set) var generation = 0

    /// Set up at launch: the Watch's mirroring start launches this app in the background and calls the handler.
    init(watchLink: PhoneWatchLink) {
        self.watchLink = watchLink
        super.init()
        store.workoutSessionMirroringStartHandler = { [weak self] session in
            Task { @MainActor in self?.connect(session) }
        }
    }

    var isWatchAvailable: Bool { watchLink.isWatchAvailable }

    func wakeWatch() async -> Bool {
        let configuration = HKWorkoutConfiguration()
        configuration.activityType = .traditionalStrengthTraining
        configuration.locationType = .indoor
        do {
            try await store.startWatchApp(toHandle: configuration)
            return true
        } catch {
            return false
        }
    }

    /// The handle the signed-in session's strength model uses.
    func bind() -> BoundWorkoutMirror { BoundWorkoutMirror(base: self) }

    func send(_ message: MirroredWorkoutMessage) async {
        guard let session, let data = try? message.encoded() else { return }
        try? await session.sendToRemoteWorkoutSession(data: data)
    }

    func queue(_ message: MirroredWorkoutMessage) { watchLink.transfer(message) }

    /// Sign-out or account switch: the session and the callbacks of the old account's model go, so nothing of its
    /// session reaches the next account's model.
    func reset() {
        generation += 1
        session = nil
        onReceive = { _ in }
        onConnect = {}
    }

    private func connect(_ session: HKWorkoutSession) {
        session.delegate = self
        self.session = session
        onConnect()
    }

    fileprivate func disconnected(_ session: HKWorkoutSession) {
        if self.session === session { self.session = nil }
    }
}

extension PhoneWorkoutMirror: HKWorkoutSessionDelegate {
    nonisolated func workoutSession(
        _ workoutSession: HKWorkoutSession, didChangeTo toState: HKWorkoutSessionState,
        from fromState: HKWorkoutSessionState, date: Date
    ) {
        guard toState == .ended else { return }
        Task { @MainActor in self.disconnected(workoutSession) }
    }

    nonisolated func workoutSession(_ workoutSession: HKWorkoutSession, didFailWithError error: any Error) {}

    /// Decoded off the main actor, so only Sendable values cross.
    nonisolated func workoutSession(
        _ workoutSession: HKWorkoutSession, didReceiveDataFromRemoteWorkoutSession data: [Data]
    ) {
        let messages = data.compactMap { try? MirroredWorkoutMessage($0) }
        let sender = ObjectIdentifier(workoutSession)
        // Only the connected session's data: a late batch of an earlier one (e.g. before a sign-out) is dropped; the
        // model's store also adopts only its own account's messages.
        Task { @MainActor in
            guard self.session.map(ObjectIdentifier.init) == sender else { return }
            messages.forEach(self.onReceive)
        }
    }

    /// The Watch went away: logging goes on here, the finish is queued for it, and the sync converges the rest.
    nonisolated func workoutSession(
        _ workoutSession: HKWorkoutSession, didDisconnectFromRemoteDeviceWithError error: (any Error)?
    ) {
        Task { @MainActor in self.disconnected(workoutSession) }
    }
}
