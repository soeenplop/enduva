import EnduvaAPIClient
import Foundation
import Observation

/// Thrown when an API request bound to an earlier auth session attempts to read a token after sign-out or account switch.
public enum AuthSessionError: Error, Equatable, Sendable {
    case sessionEnded
}

/// Which devices a sign-out revokes at the API before it ends the session at Auth (ADR-0005).
public enum DeviceRevocation: Equatable, Sendable {
    case none
    /// The iPhone's sign-out: every other device of the account (`POST /v1/devices/revoke-all`).
    case otherDevices
    /// The Watch's wipe: its own device (`DELETE /v1/devices/{id}`).
    case device(id: String)
}

/// The app's session: signed out, or signed in with tokens kept in a `TokenStore`. Hands the API client an access
/// token that is refreshed shortly before it expires, one refresh at a time (Auth rotates refresh tokens, so two
/// parallel refreshes would end the session).
@MainActor @Observable
public final class AuthModel {
    public enum State: Equatable, Sendable {
        case signedOut
        case signedIn(email: String)
    }

    public private(set) var state: State
    /// Rotates whenever a session starts, ends, or switches accounts so background work can never cross accounts.
    public private(set) var sessionId = UUID()
    public let config: AppConfig

    private let auth: AuthAPI
    private let store: any TokenStore
    private let now: @Sendable () -> Date
    @ObservationIgnored private var tokens: AuthTokens?
    @ObservationIgnored private var refreshing: Task<AuthTokens, any Error>?
    /// Runs whenever a signed-in session ends here (sign-out, rejection, terminal refresh failure): the iPhone tells
    /// the Watch to wipe, the Watch wipes its local account data (ADR-0005).
    @ObservationIgnored public var onSessionEnded: (@MainActor () -> Void)?

    /// An access token is refreshed when it has less than this left, so it doesn't expire on its way to the API.
    static let refreshMargin: TimeInterval = 60

    public init(auth: AuthAPI, store: any TokenStore, now: @escaping @Sendable () -> Date = Date.init) {
        self.auth = auth
        self.store = store
        self.now = now
        config = auth.config
        tokens = store.load()
        state = tokens.map { .signedIn(email: $0.email) } ?? .signedOut
    }

    public func signIn(email: String, password: String, captchaToken: String) async throws(AuthError) {
        start(try await auth.signIn(email: email, password: password, captchaToken: captchaToken))
    }

    /// Finishes an OAuth sign-in with the code Auth redirected to the callback URL.
    public func signIn(code: String, verifier: String) async throws(AuthError) {
        start(try await auth.exchangeCode(code, verifier: verifier))
    }

    /// Finishes a native Sign in with Apple (task 0.14): signs in with the ID token, then hands Apple's
    /// authorization code to the API, which keeps the refresh token to revoke the authorization on account deletion.
    /// A failed hand-over doesn't fail the sign-in: deletion re-authenticates with Apple then.
    public func signInWithApple(idToken: String, nonce: String, authorizationCode: String?) async throws(AuthError) {
        start(try await auth.signIn(provider: "apple", idToken: idToken, nonce: nonce))
        if let authorizationCode { _ = await storeAppleCode(authorizationCode) }
    }

    public func googleEnabled() async -> Bool { await auth.googleEnabled() }

    public func appleEnabled() async -> Bool { await auth.appleEnabled() }

    public func authorizeURL(provider: String, pkce: PKCE) -> URL {
        auth.authorizeURL(provider: provider, codeChallenge: pkce.challenge)
    }

    /// Signs out here and tries to end the session at Auth. The local session ends in every case; if Auth can't be
    /// reached, tokens already issued stay valid at the API until they expire (at most an hour), as on the web.
    /// Auth's logout needs a valid bearer, so an expiring access token is refreshed first (joining a refresh already in
    /// flight); the fresh tokens are only used for the logout and never stored. If that refresh fails, the old token
    /// is still used while it hasn't expired. With `revoking` the same bearer first revokes devices at the API, which
    /// also ends their sessions at Auth (ADR-0005): the iPhone's sign-out revokes the account's other devices, so a
    /// linked Watch is locked out server side; the Watch's wipe revokes its own device, so it doesn't stay active. If
    /// the API can't be reached, the local sign-out still completes (the Watch is then wiped over WatchConnectivity).
    public func signOut(revoking: DeviceRevocation = .none) async {
        guard let ended = tokens else { return end() }
        let inFlight = refreshing
        end()
        var bearer = ended.accessToken
        if ended.expiresAt.timeIntervalSince(now()) <= Self.refreshMargin {
            let refresh = inFlight ?? Task { [auth] in try await auth.refresh(ended.refreshToken) }
            if let fresh = try? await refresh.value {
                bearer = fresh.accessToken
            } else if ended.expiresAt <= now() {
                return
            }
        }
        let revokingBearer = bearer
        let client = config.api.client { revokingBearer }
        switch revoking {
        case .none: break
        case .otherDevices: _ = try? await client.revokeAllDevices()
        case .device(let id): _ = try? await client.revokeDevice(path: .init(id: id))
        }
        try? await auth.signOut(accessToken: bearer)
    }

    /// Starts a session from tokens obtained elsewhere: the Watch's own device session (ADR-0005). The address is read
    /// from the access token, as the exchange answer carries no user.
    public func signIn(deviceTokens accessToken: String, refreshToken: String, expiresAt: Date) {
        start(
            AuthTokens(
                accessToken: accessToken, refreshToken: refreshToken, expiresAt: expiresAt,
                email: Self.email(inAccessToken: accessToken)))
    }

    /// The `email` claim of a JWT, unverified (only for display and session identity); empty if there is none.
    nonisolated static func email(inAccessToken token: String) -> String {
        claim("email", inAccessToken: token) ?? ""
    }

    /// The account's id (the access token's `sub`, unverified), known offline: the Watch opens its account's sync
    /// store with it before it can reach the API. Nil when signed out.
    public var accountId: UUID? {
        tokens.flatMap { Self.claim("sub", inAccessToken: $0.accessToken) }.flatMap(UUID.init(uuidString:))
    }

    /// A string claim of a JWT, unverified.
    nonisolated static func claim(_ name: String, inAccessToken token: String) -> String? {
        let parts = token.split(separator: ".")
        guard parts.count == 3 else { return nil }
        var payload = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        payload += String(repeating: "=", count: (4 - payload.count % 4) % 4)
        guard let data = Data(base64Encoded: payload),
            let claims = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return nil }
        return claims[name] as? String
    }

    /// The API refused the token (`401`, e.g. `device_revoked` after the account was deleted elsewhere): the session
    /// is over, and nothing of it is kept.
    public func sessionRejected() {
        end()
    }

    /// The API refused `session`'s token: ends it only while it is still the current session, so a late `401` for an
    /// earlier session never signs out the one that replaced it.
    public func sessionRejected(_ session: UUID) {
        if isSessionActive(session) { end() }
    }

    /// A current access token, refreshed first if it is about to expire; nil when signed out. A refresh token Auth no
    /// longer accepts signs the user out.
    public func accessToken() async throws -> String? {
        guard let tokens else { return nil }
        if tokens.expiresAt.timeIntervalSince(now()) > Self.refreshMargin { return tokens.accessToken }
        let task = refreshing ?? Task { [auth] in try await auth.refresh(tokens.refreshToken) }
        refreshing = task
        defer { if refreshing == task { refreshing = nil } }
        do {
            let fresh = try await task.value
            // A sign-out or another sign-in while refreshing wins: its session is not replaced by the old one.
            guard self.tokens == tokens else { return self.tokens?.accessToken }
            start(fresh)
            return fresh.accessToken
        } catch AuthError.sessionExpired {
            if self.tokens == tokens { end() }
            return nil
        }
    }

    /// Whether `expectedSessionId` is still the active signed-in session.
    public func isSessionActive(_ expectedSessionId: UUID) -> Bool {
        tokens != nil && sessionId == expectedSessionId
    }

    /// Returns a current access token only while `expectedSessionId` remains active; throws `AuthSessionError.sessionEnded`
    /// if the user signed out or switched accounts, preventing cross-account transmission.
    public func accessToken(forSession expectedSessionId: UUID) async throws -> String? {
        guard isSessionActive(expectedSessionId) else { throw AuthSessionError.sessionEnded }
        let token = try await accessToken()
        guard isSessionActive(expectedSessionId) else { throw AuthSessionError.sessionEnded }
        return token
    }

    /// The generated API client, sending this session's access token.
    public func client() -> Client {
        config.api.client { [weak self] in try await self?.accessToken() }
    }

    /// An API client pinned to one session generation; throws `AuthSessionError.sessionEnded` after sign-out or account switch.
    /// `admit` runs after the token is acquired, right before each request is sent (e.g. `HealthDataSendGate`).
    /// `timeout` raises how long a request may wait for data (`APIEnvironment.client`).
    public func sessionClient(
        forSession expectedSessionId: UUID? = nil,
        timeout: TimeInterval? = nil,
        admit: (@Sendable (_ operationID: String) async throws -> Void)? = nil
    ) -> Client {
        let boundSession = expectedSessionId ?? sessionId
        return config.api.client(
            timeout: timeout,
            accessToken: { [weak self] in
                guard let self else { throw AuthSessionError.sessionEnded }
                return try await self.accessToken(forSession: boundSession)
            },
            admit: admit)
    }

    private func start(_ fresh: AuthTokens) {
        // A refresh answer may leave out the user; the address doesn't change within a session.
        let email = fresh.email.isEmpty ? tokens?.email ?? "" : fresh.email
        let isNewSession = tokens == nil || tokens?.email != email
        let kept = AuthTokens(
            accessToken: fresh.accessToken, refreshToken: fresh.refreshToken, expiresAt: fresh.expiresAt, email: email)
        tokens = kept
        if isNewSession { sessionId = UUID() }
        store.save(kept)
        state = .signedIn(email: email)
    }

    private func end() {
        let wasSignedIn = tokens != nil
        tokens = nil
        refreshing = nil
        sessionId = UUID()
        store.clear()
        state = .signedOut
        if wasSignedIn { onSessionEnded?() }
    }
}
