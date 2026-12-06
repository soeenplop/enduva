import Foundation
import Testing

@testable import EnduvaKit

/// In the API suite: each test has its own `APIStub.Server`.
extension APIClientTests {
    /// A `401` for A's profile request that lands after B signed in belongs to A's ended session: B stays signed in.
    @Test func aStaleSessionsRejectionKeepsTheNewSession() async throws {
        server.answer = (
            401,
            #"{"type":"about:blank","title":"Unauthorized","status":401,"code":"device_revoked"}"#
        )
        let profile = server.gate("GET")
        let auth = AuthStub { _ in (200, session("token-B", email: "b@example.test")) }
        let model = AuthModel(auth: auth.api(server.config), store: store)
        let sessionA = model.sessionId
        let load = Task { await model.loadProfile(forSession: sessionA) }
        await profile.arrived()
        model.sessionRejected()
        try await model.signIn(email: "b@example.test", password: "secret", captchaToken: "token")
        profile.release()
        guard case .signedOut = await load.value else {
            Issue.record("expected A's rejection")
            return
        }
        #expect(server.authorization == "Bearer access")
        #expect(model.state == .signedIn(email: "b@example.test") && store.load()?.accessToken == "token-B")
    }
}
