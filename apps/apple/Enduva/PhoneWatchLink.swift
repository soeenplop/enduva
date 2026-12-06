import EnduvaKit
import Foundation
import WatchConnectivity

/// The iPhone's end of the Watch link (ADR-0005): answers the Watch's request for a link code, pushes a code when the
/// user signs in, and tells the Watch to wipe whenever this session ends. Codes travel only over WatchConnectivity,
/// which talks to this app on the paired Watch only.
@MainActor
final class PhoneWatchLink: NSObject {
    private let auth: AuthModel
    private let session: WCSession?

    init(auth: AuthModel) {
        self.auth = auth
        session = WCSession.isSupported() ? WCSession.default : nil
        super.init()
        auth.onSessionEnded = { [weak self] in self?.sessionEnded() }
        session?.delegate = self
        session?.activate()
    }

    /// After a sign-in: hands the Watch a code right away if it is there to take it.
    func signedIn() {
        guard let session, session.activationState == .activated, session.isWatchAppInstalled, session.isReachable
        else { return }
        Task {
            let message = await auth.createWatchLink()
            guard case .link = message else { return }
            session.sendMessage(message.dictionary, replyHandler: nil, errorHandler: nil)
        }
    }

    /// The session ended here: the application context reaches the Watch even after a disconnect, the message wipes
    /// a reachable Watch at once.
    private func sessionEnded() {
        guard let session, session.activationState == .activated, session.isWatchAppInstalled else { return }
        let message = WatchLinkMessage.signedOut(at: Date()).dictionary
        try? session.updateApplicationContext(message)
        if session.isReachable { session.sendMessage(message, replyHandler: nil, errorHandler: nil) }
    }

    private func reply(to message: WatchLinkMessage?) async -> WatchLinkMessage {
        guard message == .requestLink, auth.state != .signedOut else { return .unavailable }
        return await auth.createWatchLink()
    }
}

/// WatchConnectivity calls back on a background queue; the dictionaries are decoded there and only Sendable values
/// cross to the main actor.
extension PhoneWatchLink: WCSessionDelegate {
    nonisolated func session(
        _ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: (any Error)?
    ) {}

    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}

    /// A Watch switch: activate again for the new Watch.
    nonisolated func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }

    nonisolated func session(
        _ session: WCSession, didReceiveMessage message: [String: Any],
        replyHandler: @escaping ([String: Any]) -> Void
    ) {
        let request = WatchLinkMessage(message)
        let reply = UncheckedReply(send: replyHandler)
        Task { @MainActor in reply.send(await self.reply(to: request).dictionary) }
    }
}

/// WatchConnectivity's reply handler isn't marked Sendable; it may be called from any thread.
nonisolated private struct UncheckedReply: @unchecked Sendable {
    let send: ([String: Any]) -> Void
}
