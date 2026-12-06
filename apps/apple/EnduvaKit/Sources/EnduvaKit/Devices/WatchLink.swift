import EnduvaAPIClient
import Foundation
import Observation

/// What the iPhone and the Watch tell each other over WatchConnectivity (ADR-0005), as property-list dictionaries.
/// Times are the iPhone's clock, so the Watch only ever compares the iPhone's times with each other.
public enum WatchLinkMessage: Equatable, Sendable {
    /// Watch → iPhone: the Watch is signed out and asks for a link code.
    case requestLink
    /// iPhone → Watch: a single-use link code for the Watch's own session, created at `issuedAt`.
    case link(code: String, issuedAt: Date)
    /// iPhone → Watch: no code (the iPhone is signed out, or the API refused or couldn't be reached).
    case unavailable
    /// iPhone → Watch (application context, so it survives a disconnect): the iPhone's session ended at `at`.
    case signedOut(at: Date)

    private enum Key {
        static let kind = "enduva.watchLink"
        static let code = "code"
        static let time = "time"
    }

    public var dictionary: [String: Any] {
        switch self {
        case .requestLink: [Key.kind: "requestLink"]
        case .link(let code, let issuedAt):
            [Key.kind: "link", Key.code: code, Key.time: issuedAt.timeIntervalSince1970]
        case .unavailable: [Key.kind: "unavailable"]
        case .signedOut(let at): [Key.kind: "signedOut", Key.time: at.timeIntervalSince1970]
        }
    }

    public init?(_ dictionary: [String: Any]) {
        let time = (dictionary[Key.time] as? Double).map { Date(timeIntervalSince1970: $0) }
        switch dictionary[Key.kind] as? String {
        case "requestLink": self = .requestLink
        case "unavailable": self = .unavailable
        case "link":
            guard let code = dictionary[Key.code] as? String, let time else { return nil }
            self = .link(code: code, issuedAt: time)
        case "signedOut":
            guard let time else { return nil }
            self = .signedOut(at: time)
        default: return nil
        }
    }
}

extension AuthModel {
    /// iPhone: a link code for the paired Watch, or `.unavailable`. A `401` ends this session, as everywhere.
    public func createWatchLink(now: Date = Date()) async -> WatchLinkMessage {
        let session = sessionId
        guard isSessionActive(session),
            let response = try? await sessionClient(forSession: session).createDeviceLink()
        else { return .unavailable }
        switch response {
        case .created(let created):
            guard let link = try? created.body.json else { return .unavailable }
            return .link(code: link.code, issuedAt: now)
        case .unauthorized:
            sessionRejected(session)
            return .unavailable
        default:
            return .unavailable
        }
    }
}

/// The Watch's side of its device session (ADR-0005): exchanges a link code from the iPhone for its own session,
/// which `AuthModel` keeps in the Watch's Keychain and refreshes at Auth on its own, and wipes it when the iPhone
/// signs out, when the API refuses it (`401`, e.g. `device_revoked`) or when Auth no longer refreshes it.
@MainActor @Observable
public final class WatchDeviceSession {
    public enum Status: Equatable, Sendable {
        case idle
        case linking
        /// The exchange failed (expired or used code, no network): ask the iPhone again.
        case failed
    }

    public private(set) var status = Status.idle
    public let auth: AuthModel
    private let defaults: UserDefaults
    private let deviceName: String

    /// When the iPhone issued the code of the current session (its clock). A sign-out at or before it is older than
    /// this session and doesn't wipe it.
    static let linkIssuedAtKey = "enduva.watch.linkIssuedAt"

    public init(auth: AuthModel, defaults: UserDefaults = .standard, deviceName: String = "Apple Watch") {
        self.auth = auth
        self.defaults = defaults
        self.deviceName = deviceName
    }

    public var isSignedIn: Bool { auth.state != .signedOut }

    private var linkIssuedAt: Date? {
        get { defaults.object(forKey: Self.linkIssuedAtKey) as? Date }
        set { defaults.set(newValue, forKey: Self.linkIssuedAtKey) }
    }

    /// Handles a message from the iPhone.
    public func receive(_ message: WatchLinkMessage) async {
        switch message {
        case .link(let code, let issuedAt):
            await exchange(code, issuedAt: issuedAt)
        case .signedOut(let at):
            guard isSignedIn, linkIssuedAt.map({ at > $0 }) ?? true else { return }
            await wipe()
        case .unavailable:
            if status == .linking { status = .failed }
        case .requestLink:
            break
        }
    }

    /// Checks the session with the API (on launch and when the app becomes active): a `401` (`device_revoked` after a
    /// sign-out on the iPhone, or a removed session) ends it here and wipes the Watch, even if the wipe message never
    /// arrived. Anything else (offline) keeps it.
    public func verify() async {
        let session = auth.sessionId
        guard auth.isSessionActive(session),
            case .unauthorized = try? await auth.sessionClient(forSession: session).getMe()
        else { return }
        auth.sessionRejected(session)
    }

    /// Ends the session here, then at Auth (best effort): `AuthModel.signOut` clears the Keychain first.
    public func wipe() async {
        linkIssuedAt = nil
        await auth.signOut()
    }

    private func exchange(_ code: String, issuedAt: Date) async {
        // A signed-in Watch ignores codes: the iPhone only sends a new one after its own sign-out wiped this session.
        guard !isSignedIn, status != .linking else { return }
        status = .linking
        let client = auth.config.api.client { nil }
        let body = Components.Schemas.DeviceExchange(code: code, name: deviceName)
        guard case .created(let created) = try? await client.exchangeDeviceLink(body: .json(body)),
            let session = try? created.body.json, !isSignedIn
        else {
            status = .failed
            return
        }
        linkIssuedAt = issuedAt
        auth.signIn(deviceTokens: session.accessToken, refreshToken: session.refreshToken, expiresAt: session.expiresAt)
        status = .idle
    }
}
