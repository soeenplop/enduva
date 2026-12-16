import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

let config = AppConfig(
    supabaseURL: URL(string: "https://auth.example.test")!, publishableKey: "sb_publishable_test",
    api: APIEnvironment(baseURL: URL(string: "https://api.example.test")!),
    webOrigin: URL(string: "https://app.example.test")!, turnstileSiteKey: "site-key",
    oauthCallbackURL: URL(string: "de.enduva.app://auth-callback")!)

/// Answers every Auth request from a closure and records what was sent.
final class AuthStub: @unchecked Sendable {
    private let lock = NSLock()
    private var sent: [URLRequest] = []
    private let answer: @Sendable (URLRequest) -> (Int, String)

    init(_ answer: @escaping @Sendable (URLRequest) -> (Int, String)) {
        self.answer = answer
    }

    var requests: [URLRequest] { lock.withLock { sent } }

    var api: AuthAPI { api(config) }

    /// Auth with `config`, e.g. a test's own `APIStub.Server` configuration.
    func api(_ config: AppConfig) -> AuthAPI {
        AuthAPI(config: config) { request in
            self.lock.withLock { self.sent.append(request) }
            let (status, body) = self.answer(request)
            return (
                Data(body.utf8),
                HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
            )
        }
    }
}

func session(
    _ access: String, refresh: String = "refresh", expiresIn: TimeInterval = 3600, email: String? = "sam@example.test"
)
    -> String
{
    let user = email.map { #","user":{"email":"\#($0)"}"# } ?? ""
    let expiry = Int(Date().timeIntervalSince1970 + expiresIn)
    return #"{"access_token":"\#(access)","refresh_token":"\#(refresh)","expires_at":\#(expiry)\#(user)}"#
}

func body(_ request: URLRequest) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]) ?? [:]
}

@Suite struct AuthAPITests {
    @Test func signsInWithPasswordAndCaptchaLikeTheWebApp() async throws {
        let stub = AuthStub { _ in (200, session("access")) }
        let tokens = try await stub.api.signIn(email: "sam@example.test", password: "secret", captchaToken: "captcha")
        let request = try #require(stub.requests.first)
        #expect(request.url?.absoluteString == "https://auth.example.test/auth/v1/token?grant_type=password")
        #expect(request.value(forHTTPHeaderField: "apikey") == "sb_publishable_test")
        #expect(body(request)["email"] as? String == "sam@example.test")
        #expect((body(request)["gotrue_meta_security"] as? [String: String])?["captcha_token"] == "captcha")
        #expect(tokens.accessToken == "access" && tokens.email == "sam@example.test")
    }

    @Test(arguments: [
        (400, #"{"error_code":"invalid_credentials"}"#, AuthError.invalidCredentials),
        (400, #"{"error_code":"email_not_confirmed"}"#, .emailNotConfirmed),
        (400, #"{"error_code":"captcha_failed"}"#, .captchaFailed),
        (429, #"{"error_code":"over_request_rate_limit"}"#, .rateLimited),
        (500, "oops", .unavailable),
        (200, "{}", .unavailable),
    ])
    func mapsAuthErrors(status: Int, answer: String, expected: AuthError) async {
        let stub = AuthStub { _ in (status, answer) }
        await #expect(throws: expected) {
            try await stub.api.signIn(email: "a@b.test", password: "x", captchaToken: "c")
        }
    }

    @Test func aRefreshTokenAuthNoLongerAcceptsEndsTheSession() async {
        let stub = AuthStub { _ in (400, #"{"error_code":"refresh_token_not_found"}"#) }
        await #expect(throws: AuthError.sessionExpired) { try await stub.api.refresh("old") }
    }

    @Test func readsWhetherGoogleIsEnabled() async {
        #expect(await AuthStub { _ in (200, #"{"external":{"google":true}}"#) }.api.googleEnabled())
        #expect(!(await AuthStub { _ in (200, #"{"external":{"google":false}}"#) }.api.googleEnabled()))
        #expect(!(await AuthStub { _ in (503, "") }.api.googleEnabled()))
    }

    @Test func startsGoogleSignInWithPKCEAndTheAppCallback() throws {
        let url = AuthStub { _ in (200, "") }.api.authorizeURL(provider: "google", codeChallenge: "challenge")
        let items = try #require(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        #expect(url.path == "/auth/v1/authorize")
        #expect(items.contains(URLQueryItem(name: "redirect_to", value: "de.enduva.app://auth-callback")))
        #expect(items.contains(URLQueryItem(name: "code_challenge", value: "challenge")))
        #expect(items.contains(URLQueryItem(name: "code_challenge_method", value: "s256")))
    }

    @Test func pkceMatchesTheRFCExample() {
        let pkce = PKCE(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        #expect(pkce.challenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
        #expect(PKCE().verifier.count == 43)
    }

    @Test func readsTheConfigFromInfoPlist() {
        let info = [
            "EnduvaSupabaseURL": "https://auth.example.test", "EnduvaSupabasePublishableKey": "sb_publishable_test",
            "EnduvaAPIBaseURL": "https://api.example.test", "EnduvaWebOrigin": "https://app.example.test",
            "EnduvaTurnstileSiteKey": "site-key", "EnduvaOAuthCallbackURL": "de.enduva.app://auth-callback",
        ]
        #expect(AppConfig(info: info) == config)
        #expect(AppConfig(info: info.merging(["EnduvaAPIBaseURL": ""]) { $1 }) == nil)
    }
}

@MainActor @Suite struct AuthModelTests {
    @Test func signInStoresTheTokensAndSignOutClearsThem() async throws {
        let stub = AuthStub { _ in (200, session("access")) }
        let store = InMemoryTokenStore()
        let model = AuthModel(auth: stub.api, store: store)
        #expect(model.state == .signedOut)
        try await model.signIn(email: "sam@example.test", password: "secret", captchaToken: "c")
        #expect(model.state == .signedIn(email: "sam@example.test"))
        #expect(store.load()?.accessToken == "access")
        // A new launch picks the session up from the store.
        #expect(AuthModel(auth: stub.api, store: store).state == .signedIn(email: "sam@example.test"))
        await model.signOut()
        #expect(model.state == .signedOut && store.load() == nil)
        #expect(stub.requests.last?.url?.absoluteString == "https://auth.example.test/auth/v1/logout?scope=local")
        #expect(stub.requests.last?.value(forHTTPHeaderField: "Authorization") == "Bearer access")
    }

    @Test func signOutWithAnExpiredTokenRefreshesForTheLogoutWithoutStoringIt() async throws {
        let stub = AuthStub { request in
            request.url?.query == "grant_type=refresh_token" ? (200, session("fresh", refresh: "next")) : (204, "")
        }
        let expired = AuthTokens(
            accessToken: "expired", refreshToken: "r1", expiresAt: Date().addingTimeInterval(-600),
            email: "sam@example.test")
        let store = InMemoryTokenStore(expired)
        let model = AuthModel(auth: stub.api, store: store)
        await model.signOut()
        #expect(model.state == .signedOut && store.load() == nil)
        let logout = try #require(stub.requests.last)
        #expect(logout.url?.path == "/auth/v1/logout")
        #expect(logout.value(forHTTPHeaderField: "Authorization") == "Bearer fresh")
    }

    @Test func signOutNearExpiryStillLogsOutWithTheOldTokenWhenTheRefreshFails() async throws {
        let stub = AuthStub { request in
            request.url?.query == "grant_type=refresh_token"
                ? (429, #"{"error_code":"over_request_rate_limit"}"#) : (204, "")
        }
        let expiring = AuthTokens(
            accessToken: "still-valid", refreshToken: "r1", expiresAt: Date().addingTimeInterval(30),
            email: "sam@example.test")
        let store = InMemoryTokenStore(expiring)
        let model = AuthModel(auth: stub.api, store: store)
        await model.signOut()
        #expect(model.state == .signedOut && store.load() == nil)
        let logout = try #require(stub.requests.last)
        #expect(logout.url?.path == "/auth/v1/logout")
        #expect(logout.value(forHTTPHeaderField: "Authorization") == "Bearer still-valid")
    }

    @Test func refreshesAnExpiringTokenOnceForParallelCallers() async throws {
        let stub = AuthStub { _ in (200, session("fresh", refresh: "next", email: nil)) }
        let old = AuthTokens(
            accessToken: "old", refreshToken: "r1", expiresAt: Date().addingTimeInterval(30), email: "sam@example.test")
        let store = InMemoryTokenStore(old)
        let model = AuthModel(auth: stub.api, store: store)
        async let first = model.accessToken()
        async let second = model.accessToken()
        #expect(try await [first, second] == ["fresh", "fresh"])
        #expect(stub.requests.count == 1)
        #expect(body(stub.requests[0])["refresh_token"] as? String == "r1")
        #expect(store.load()?.refreshToken == "next")
        // The refresh answer had no user: the address is kept.
        #expect(model.state == .signedIn(email: "sam@example.test"))
        #expect(try await model.accessToken() == "fresh")
        #expect(stub.requests.count == 1)
    }

    @Test func aRejectedRefreshSignsOut() async throws {
        let stub = AuthStub { _ in (400, #"{"error_code":"refresh_token_already_used"}"#) }
        let expired = AuthTokens(accessToken: "old", refreshToken: "r1", expiresAt: .distantPast, email: "a@b.test")
        let model = AuthModel(auth: stub.api, store: InMemoryTokenStore(expired))
        #expect(try await model.accessToken() == nil)
        #expect(model.state == .signedOut)
    }

    @Test func anUnreachableAuthKeepsTheSession() async {
        let stub = AuthStub { _ in (503, "") }
        let expired = AuthTokens(accessToken: "old", refreshToken: "r1", expiresAt: .distantPast, email: "a@b.test")
        let model = AuthModel(auth: stub.api, store: InMemoryTokenStore(expired))
        await #expect(throws: AuthError.unavailable) { try await model.accessToken() }
        #expect(model.state == .signedIn(email: "a@b.test"))
    }

    @Test func theAPIRejectingTheSessionSignsOut() {
        let tokens = AuthTokens(accessToken: "a", refreshToken: "r", expiresAt: .distantFuture, email: "a@b.test")
        let store = InMemoryTokenStore(tokens)
        let model = AuthModel(auth: AuthStub { _ in (200, "") }.api, store: store)
        model.sessionRejected()
        #expect(model.state == .signedOut && store.load() == nil)
    }
}

/// What one `APIStub.Server` answers and what it got.
private struct APIStubState {
    var answer: (status: Int, body: String) = (200, "")
    var answers: [String: (status: Int, body: String)] = [:]
    var pathAnswers: [String: (status: Int, body: String)] = [:]
    var delays: [String: TimeInterval] = [:]
    var gates: [String: APIStub.Gate] = [:]
    var request: APIStub.Recorded?
    var authorization: String?
}

/// The API stub: each test gets its own `Server` on its own host, so tests never see each other's requests or
/// answers, whichever suites run at the same time (#230). The protocol is registered once and only takes the
/// `*.api.example.test` hosts.
final class APIStub: URLProtocol, @unchecked Sendable {
    /// The last request a server answered.
    struct Recorded {
        let method: String
        let path: String
        let body: [String: Any]
    }

    /// One test's API: its answers and what it got.
    final class Server: @unchecked Sendable {
        let host = "\(UUID().uuidString.lowercased()).api.example.test"
        private let lock = NSLock()
        private var state = APIStubState()

        /// The answer to every request, unless `answers` has one for its method.
        var answer: (status: Int, body: String) {
            get { lock.withLock { state.answer } }
            set { lock.withLock { state.answer = newValue } }
        }
        /// Answers for one HTTP method instead of `answer`.
        var answers: [String: (status: Int, body: String)] {
            get { lock.withLock { state.answers } }
            set { lock.withLock { state.answers = newValue } }
        }
        /// Answers for individual request paths, taking precedence over method and default answers.
        var pathAnswers: [String: (status: Int, body: String)] {
            get { lock.withLock { state.pathAnswers } }
            set { lock.withLock { state.pathAnswers = newValue } }
        }
        /// How long a GET answer is held back.
        var delays: [String: TimeInterval] {
            get { lock.withLock { state.delays } }
            set { lock.withLock { state.delays = newValue } }
        }
        /// Holds every `method` answer until the returned gate is released.
        func gate(_ method: String) -> Gate {
            let gate = Gate()
            lock.withLock { state.gates[method] = gate }
            return gate
        }
        var request: Recorded? { lock.withLock { state.request } }
        var authorization: String? { lock.withLock { state.authorization } }

        /// The app configuration that talks to this server.
        var config: AppConfig {
            AppConfig(
                supabaseURL: EnduvaKitTests.config.supabaseURL, publishableKey: "sb_publishable_test",
                api: APIEnvironment(baseURL: URL(string: "https://\(host)")!),
                webOrigin: EnduvaKitTests.config.webOrigin, turnstileSiteKey: "site-key",
                oauthCallbackURL: EnduvaKitTests.config.oauthCallbackURL)
        }

        /// Records `request` and returns its answer and how long, or until which gate, to hold it back.
        fileprivate func receive(
            _ request: URLRequest
        ) -> (answer: (status: Int, body: String), hold: (delay: TimeInterval, gate: Gate?)) {
            let method = request.httpMethod ?? ""
            let path = request.url?.path ?? ""
            return lock.withLock {
                state.authorization = request.value(forHTTPHeaderField: "Authorization")
                state.request = Recorded(method: method, path: path, body: APIStub.json(request))
                let answer = state.pathAnswers[path] ?? state.answers[method] ?? state.answer
                return (answer, (state.delays[method] ?? 0, state.gates[method]))
            }
        }
    }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var servers: [String: Server] = [:]
    private static let registered: Void = { URLProtocol.registerClass(APIStub.self) }()

    /// A new server for one test.
    static func server() -> Server {
        _ = registered
        let server = Server()
        lock.withLock { servers[server.host] = server }
        return server
    }

    private static func server(for request: URLRequest) -> Server? {
        guard let host = request.url?.host else { return nil }
        return lock.withLock { servers[host] }
    }

    override static func canInit(with request: URLRequest) -> Bool {
        request.url?.host?.hasSuffix(".api.example.test") == true
    }
    override static func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let server = Self.server(for: request) else {
            return client?.urlProtocol(self, didFailWithError: URLError(.cannotFindHost)) ?? ()
        }
        let ((status, body), (delay, gate)) = server.receive(request)
        Self.deliver(after: delay, or: gate) { self.answer(status, body) }
    }

    private func answer(_ status: Int, _ body: String) {
        let contentType = (200..<300).contains(status) ? "application/json" : "application/problem+json"
        let response = HTTPURLResponse(
            url: request.url!, statusCode: status, httpVersion: nil,
            headerFields: ["Content-Type": contentType, "WWW-Authenticate": "Bearer", "ETag": "\"1-x\""])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}

    /// The JSON body, which reaches a URLProtocol as a stream. Read until the stream ends: `hasBytesAvailable` can be
    /// false before a streamed body's first bytes arrive, which made the body look empty now and then (#230).
    fileprivate static func json(_ request: URLRequest) -> [String: Any] {
        if let body = request.httpBody { return object(body) }
        guard let stream = request.httpBodyStream else { return [:] }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while true {
            let read = stream.read(&buffer, maxLength: buffer.count)
            if read <= 0 { break }
            data.append(buffer, count: read)
        }
        return object(data)
    }

    private static func object(_ data: Data) -> [String: Any] {
        (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }
}

/// Each test has its own `APIStub.Server`, so the suite needs no serializing.
@MainActor @Suite struct APIClientTests {
    let store = InMemoryTokenStore(
        AuthTokens(accessToken: "access", refreshToken: "r", expiresAt: .distantFuture, email: "a@b.test"))
    let server = APIStub.server()
    var model: AuthModel { AuthModel(auth: AuthStub { _ in (200, "") }.api(server.config), store: store) }

    @Test func loadsTheProfileWithTheSessionsAccessToken() async throws {
        server.answer = (
            200,
            #"{"id":"0b5f8f6e-6c1e-4b7a-9d6a-3d1f1f3b2c4a","displayName":"Synthetic Sam","birthDate":"1990-04-01","sex":null,"heightCm":181,"goals":[],"locale":"de","localeChosen":false,"timeZone":"Europe/Berlin","loadModel":"trimp","role":"user","onboardingCompletedAt":null,"version":1}"#
        )
        guard case .loaded(let profile, let etag) = await model.loadProfile() else {
            Issue.record("expected the profile")
            return
        }
        #expect(server.authorization == "Bearer access")
        #expect(profile.displayName == "Synthetic Sam" && profile.heightCm == 181)
        #expect(etag == "\"1-x\"")
    }

    @Test func aRevokedSessionSignsOut() async throws {
        server.answer = (
            401,
            #"{"type":"about:blank","title":"Unauthorized","status":401,"code":"device_revoked"}"#
        )
        let model = model
        guard case .signedOut = await model.loadProfile() else {
            Issue.record("expected sign-out")
            return
        }
        #expect(model.state == .signedOut && store.load() == nil)
    }

    @Test func aServerErrorKeepsTheSession() async throws {
        server.answer = (
            503, #"{"type":"about:blank","title":"x","status":503,"code":"x"}"#
        )
        let model = model
        guard case .unavailable = await model.loadProfile() else {
            Issue.record("expected unavailable")
            return
        }
        #expect(model.state == .signedIn(email: "a@b.test"))
    }
}
