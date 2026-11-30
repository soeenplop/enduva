import CryptoKit
import Foundation

/// The tokens of one signed-in session, as stored in the Keychain. `expiresAt` is the access token's expiry.
public struct AuthTokens: Codable, Sendable, Equatable {
    public let accessToken: String
    public let refreshToken: String
    public let expiresAt: Date
    public let email: String

    public init(accessToken: String, refreshToken: String, expiresAt: Date, email: String) {
        self.accessToken = accessToken
        self.refreshToken = refreshToken
        self.expiresAt = expiresAt
        self.email = email
    }
}

/// Why Auth refused a request. The sign-in screen shows one message per case; like the web app, it never tells
/// whether an account exists.
public enum AuthError: Error, Equatable, Sendable {
    /// Wrong email or password (Auth's `invalid_credentials`).
    case invalidCredentials
    /// The address isn't confirmed yet (`email_not_confirmed`).
    case emailNotConfirmed
    /// The Turnstile token was missing, expired or rejected (`captcha_failed`).
    case captchaFailed
    /// Too many attempts (HTTP 429).
    case rateLimited
    /// The refresh token is no longer valid: the session has ended and the user must sign in again.
    case sessionExpired
    /// Auth is unreachable or answered something unexpected.
    case unavailable
}

/// The Supabase Auth (GoTrue) endpoints the app uses, called over its REST API exactly like the web server does
/// (`apps/web/src/auth/gotrue.server.ts`). Stateless: `AuthModel` owns the session.
public struct AuthAPI: Sendable {
    /// Sends a request and returns the body and the response; replaced by a stub in tests.
    public typealias Send = @Sendable (URLRequest) async throws -> (Data, URLResponse)

    public let config: AppConfig
    private let send: Send

    public init(config: AppConfig, send: @escaping Send = { try await URLSession.shared.data(for: $0) }) {
        self.config = config
        self.send = send
    }

    public func signIn(email: String, password: String, captchaToken: String) async throws(AuthError) -> AuthTokens {
        try tokens(
            from: await post(
                "token?grant_type=password",
                ["email": email, "password": password, "gotrue_meta_security": ["captcha_token": captchaToken]]
            ))
    }

    public func refresh(_ refreshToken: String) async throws(AuthError) -> AuthTokens {
        do {
            return try tokens(from: await post("token?grant_type=refresh_token", ["refresh_token": refreshToken]))
        } catch .invalidCredentials {
            throw .sessionExpired
        }
    }

    /// Exchanges an OAuth authorization code for a session, with the PKCE verifier that started the sign-in.
    public func exchangeCode(_ code: String, verifier: String) async throws(AuthError) -> AuthTokens {
        try tokens(from: await post("token?grant_type=pkce", ["auth_code": code, "code_verifier": verifier]))
    }

    /// Signs in with an OpenID Connect ID token from a native provider sign-in (Sign in with Apple, task 0.14). `nonce`
    /// is the raw nonce whose SHA-256 the app put into the Apple request; Auth checks the token's `nonce` against it.
    public func signIn(provider: String, idToken: String, nonce: String) async throws(AuthError) -> AuthTokens {
        try tokens(
            from: await post("token?grant_type=id_token", ["provider": provider, "id_token": idToken, "nonce": nonce]))
    }

    /// Ends this session at Auth (`scope=local`: the user's other devices stay signed in).
    public func signOut(accessToken: String) async throws(AuthError) {
        _ = try await post("logout?scope=local", [:], accessToken: accessToken)
    }

    /// Whether Google sign-in is enabled for the project (Auth's public settings). False if Auth can't be asked.
    public func googleEnabled() async -> Bool { await providerEnabled("google") }

    /// Whether Sign in with Apple is enabled for the project. False if Auth can't be asked.
    public func appleEnabled() async -> Bool { await providerEnabled("apple") }

    private func providerEnabled(_ provider: String) async -> Bool {
        guard let (data, response) = try? await send(request("settings")),
            (response as? HTTPURLResponse)?.statusCode == 200,
            let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return false }
        return (body["external"] as? [String: Any])?[provider] as? Bool == true
    }

    /// The URL that starts an OAuth sign-in at Auth, which redirects to `config.oauthCallbackURL` with `?code=`.
    public func authorizeURL(provider: String, codeChallenge: String) -> URL {
        var components = URLComponents(
            url: config.supabaseURL.appending(path: "auth/v1/authorize"), resolvingAgainstBaseURL: false)!
        components.queryItems = [
            URLQueryItem(name: "provider", value: provider),
            URLQueryItem(name: "redirect_to", value: config.oauthCallbackURL.absoluteString),
            URLQueryItem(name: "code_challenge", value: codeChallenge),
            URLQueryItem(name: "code_challenge_method", value: "s256"),
        ]
        return components.url!
    }

    private func request(_ path: String) -> URLRequest {
        // `path` may carry a query, which `appending(path:)` would percent-encode.
        var request = URLRequest(url: URL(string: "auth/v1/\(path)", relativeTo: config.supabaseURL)!)
        request.setValue(config.publishableKey, forHTTPHeaderField: "apikey")
        request.timeoutInterval = 10
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        return request
    }

    private func post(_ path: String, _ body: [String: Any], accessToken: String? = nil) async throws(AuthError)
        -> Data
    {
        var request = request(path)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let accessToken { request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization") }
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        guard let (data, response) = try? await send(request), let http = response as? HTTPURLResponse else {
            throw .unavailable
        }
        if (200..<300).contains(http.statusCode) { return data }
        if http.statusCode == 429 { throw .rateLimited }
        let code = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error_code"] as? String
        switch code {
        // An unknown or revoked refresh token is `refresh_token_not_found` / `refresh_token_already_used`; older
        // Auth versions answer `invalid_grant` with a 400 and no `error_code`.
        case "invalid_credentials", "refresh_token_not_found", "refresh_token_already_used", "session_not_found":
            throw .invalidCredentials
        case "email_not_confirmed": throw .emailNotConfirmed
        case "captcha_failed": throw .captchaFailed
        case nil where http.statusCode == 400: throw .invalidCredentials
        default: throw .unavailable
        }
    }

    private func tokens(from data: Data) throws(AuthError) -> AuthTokens {
        struct Body: Decodable {
            let accessToken: String
            let refreshToken: String
            let expiresAt: TimeInterval
            let user: TokenUser?
        }
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        guard let body = try? decoder.decode(Body.self, from: data), !body.accessToken.isEmpty,
            !body.refreshToken.isEmpty
        else { throw .unavailable }
        return AuthTokens(
            accessToken: body.accessToken, refreshToken: body.refreshToken,
            expiresAt: Date(timeIntervalSince1970: body.expiresAt), email: body.user?.email ?? "")
    }
}

/// The part of Auth's user object a token response is read for.
private struct TokenUser: Decodable {
    let email: String?
}

/// A PKCE verifier and its S256 challenge (RFC 7636), base64url without padding.
public struct PKCE: Sendable {
    public let verifier: String
    public let challenge: String

    public init() {
        var bytes = [UInt8](repeating: 0, count: 32)
        for index in bytes.indices { bytes[index] = UInt8.random(in: .min ... .max) }
        self.init(verifier: Data(bytes).base64URL)
    }

    init(verifier: String) {
        self.verifier = verifier
        challenge = Data(SHA256.hash(data: Data(verifier.utf8))).base64URL
    }
}

/// The nonce of a Sign in with Apple request: the raw value goes to Auth, its SHA-256 (hex) into the Apple request,
/// so an ID token can't be replayed into another sign-in.
public struct AppleNonce: Sendable {
    public let raw: String
    public let hashed: String

    public init() {
        var bytes = [UInt8](repeating: 0, count: 32)
        for index in bytes.indices { bytes[index] = UInt8.random(in: .min ... .max) }
        self.init(raw: Data(bytes).base64URL)
    }

    init(raw: String) {
        self.raw = raw
        hashed = SHA256.hash(data: Data(raw.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

extension Data {
    fileprivate var base64URL: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
