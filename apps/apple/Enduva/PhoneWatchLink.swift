import EnduvaKit
import Foundation
import SwiftUI
import WatchConnectivity

extension EnvironmentValues {
    /// The Watch link, for "Connect Apple Watch" in the profile (ADR-0005); nil in previews and fixtures.
    @Entry var watchLink: PhoneWatchLink?
}

/// The iPhone's end of the Watch link (ADR-0005): hands the Watch one link code per linking window the user opens
/// (by signing in, or with "Connect Apple Watch"), and tells the Watch to wipe whenever this session ends, retrying
/// until WatchConnectivity has taken the sign-out. Codes travel only over WatchConnectivity, which talks to this app on
/// the paired Watch only.
@MainActor
final class PhoneWatchLink: NSObject {
    private let auth: AuthModel
    private let session: WCSession?
    private let outbox = WatchSignOutOutbox()
    private let window = WatchLinkWindow()

    /// Whether this iPhone can talk to a Watch at all.
    var isSupported: Bool { session != nil }

    /// A paired Watch with Enduva installed (task 2.9: a strength start wakes it).
    var isWatchAvailable: Bool {
        session.map { $0.activationState == .activated && $0.isPaired && $0.isWatchAppInstalled } ?? false
    }

    /// Queues a mirrored workout's message for the Watch (`transferUserInfo`): delivered even after a disconnect.
    func transfer(_ message: MirroredWorkoutMessage) {
        guard isWatchAvailable, let session, let info = try? message.userInfo() else { return }
        session.transferUserInfo(info)
    }

    init(auth: AuthModel) {
        self.auth = auth
        session = WCSession.isSupported() ? WCSession.default : nil
        super.init()
        auth.onSessionEnded = { [weak self] in
            self?.sessionEnded()
            // Sign-out or account deletion: no unsaved dish of the session stays on the device (#663).
            DishDraftStore.clearAll()
        }
        session?.delegate = self
        session?.activate()
    }

    /// After a sign-in: opens the linking window and hands the Watch a code right away if it is there to take it.
    func signedIn() {
        connect()
    }

    /// The user asked to link the Watch ("Connect Apple Watch" in the profile): opens the linking window; a reachable
    /// Watch gets its code now, otherwise it asks for one when it next comes up.
    func connect() {
        guard auth.state != .signedOut else { return }
        window.open()
        guard let session, session.activationState == .activated, session.isWatchAppInstalled, session.isReachable
        else { return }
        Task {
            let message = await window.issue { await self.auth.createWatchLink() }
            guard case .link = message else { return }
            session.sendMessage(message.dictionary, replyHandler: nil, errorHandler: nil)
        }
    }

    /// The session ended here (sign-out, account switch, or the API refused this session, e.g. `device_revoked`): the
    /// linking window closes before any server call of the sign-out, so no more codes, and the Watch must wipe. The sign-out is kept until WatchConnectivity
    /// takes it (the application context reaches the Watch even after a disconnect); a reachable Watch also gets it at
    /// once.
    private func sessionEnded() {
        window.close()
        let at = Date()
        outbox.record(at)
        publishSignOut()
        if let session, session.activationState == .activated, session.isReachable {
            session.sendMessage(WatchLinkMessage.signedOut(at: at).dictionary, replyHandler: nil, errorHandler: nil)
        }
    }

    /// Publishes a pending sign-out as the application context, if WatchConnectivity can take it now.
    fileprivate func publishSignOut() {
        outbox.flush { message in
            guard let session, session.activationState == .activated, session.isWatchAppInstalled else {
                throw WCError(.watchAppNotInstalled)
            }
            try session.updateApplicationContext(message.dictionary)
        }
    }

    private func reply(to message: WatchLinkMessage?) async -> WatchLinkMessage {
        guard message == .requestLink, auth.state != .signedOut else { return .unavailable }
        return await window.issue { await self.auth.createWatchLink() }
    }
}

/// WatchConnectivity calls back on a background queue; the dictionaries are decoded there and only Sendable values
/// cross to the main actor.
extension PhoneWatchLink: WCSessionDelegate {
    /// A sign-out recorded before activation (or whose update failed) goes out now.
    nonisolated func session(
        _ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: (any Error)?
    ) {
        guard activationState == .activated else { return }
        Task { @MainActor in self.publishSignOut() }
    }

    /// The Watch app was installed, or a Watch paired: retry a pending sign-out.
    nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
        Task { @MainActor in self.publishSignOut() }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        Task { @MainActor in self.publishSignOut() }
    }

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
