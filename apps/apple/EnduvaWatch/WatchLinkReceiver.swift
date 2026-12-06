import EnduvaKit
import Foundation
import WatchConnectivity

/// The Watch's end of the link (ADR-0005): asks the iPhone for a link code while signed out and hands what the
/// iPhone sends (codes, the sign-out wipe) to `WatchDeviceSession`.
@MainActor
final class WatchLinkReceiver: NSObject {
    private let device: WatchDeviceSession
    private let session: WCSession?
    /// A mirrored workout's changes the iPhone queued (`transferUserInfo`), e.g. a finish while the Watch was away.
    var onMirrored: (MirroredWorkoutMessage) -> Void = { _ in }

    /// Whether the iPhone can be reached now, so a workout started here mirrors to it.
    var isPhoneReachable: Bool { session.map { $0.activationState == .activated && $0.isReachable } ?? false }

    init(device: WatchDeviceSession) {
        self.device = device
        session = WCSession.isSupported() ? WCSession.default : nil
        super.init()
        session?.delegate = self
        session?.activate()
    }

    /// While signed out and the iPhone is reachable, asks it for a code; its reply carries the code.
    func requestLink() {
        guard !device.isSignedIn, let session, session.activationState == .activated, session.isReachable else {
            return
        }
        session.sendMessage(
            WatchLinkMessage.requestLink.dictionary,
            replyHandler: { [weak self] reply in self?.deliver(WatchLinkMessage(reply)) },
            errorHandler: { [weak self] _ in self?.deliver(.unavailable) })
    }

    /// Decoded off the main actor, so only Sendable values cross.
    nonisolated private func deliver(_ message: WatchLinkMessage?) {
        guard let message else { return }
        Task { @MainActor in
            await self.device.receive(message)
        }
    }

    /// A sign-out the iPhone recorded while the Watch was away, or the iPhone becoming reachable while signed out.
    nonisolated private func catchUp(_ session: WCSession) {
        let context = WatchLinkMessage(session.receivedApplicationContext)
        Task { @MainActor in
            if let context { await self.device.receive(context) }
            self.requestLink()
        }
    }
}

extension WatchLinkReceiver: WCSessionDelegate {
    nonisolated func session(
        _ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: (any Error)?
    ) {
        guard activationState == .activated else { return }
        catchUp(session)
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        if session.isReachable { catchUp(session) }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        deliver(WatchLinkMessage(applicationContext))
    }

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        deliver(WatchLinkMessage(message))
    }

    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
        guard let message = MirroredWorkoutMessage(userInfo: userInfo) else { return }
        Task { @MainActor in self.onMirrored(message) }
    }
}
