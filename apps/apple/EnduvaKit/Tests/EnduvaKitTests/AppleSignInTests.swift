import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

@Suite struct AppleSignInAuthTests {
    @Test func theNonceHashIsTheHexSHA256OfTheRawValue() {
        let nonce = AppleNonce(raw: "abc")
        #expect(nonce.hashed == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        #expect(AppleNonce().raw != AppleNonce().raw)
    }

    @Test func signsInWithTheIDTokenAndTheRawNonce() async throws {
        let stub = AuthStub { _ in (200, session("access")) }
        let tokens = try await stub.api.signIn(provider: "apple", idToken: "id-token", nonce: "raw")
        let request = try #require(stub.requests.first)
        #expect(request.url?.absoluteString == "https://auth.example.test/auth/v1/token?grant_type=id_token")
        #expect(body(request)["provider"] as? String == "apple" && body(request)["id_token"] as? String == "id-token")
        #expect(body(request)["nonce"] as? String == "raw" && tokens.accessToken == "access")
    }

    @Test func readsWhetherAppleIsEnabled() async {
        let on = AuthStub { _ in (200, #"{"external":{"apple":true,"google":false}}"#) }
        let (apple, google) = (await on.api.appleEnabled(), await on.api.googleEnabled())
        #expect(apple && !google)
        let down = await AuthStub { _ in (500, "") }.api.appleEnabled()
        #expect(!down)
    }
}

/// In the serialized API suite: they share `APIStub`.
extension APIClientTests {
    @Test func handsTheAppleCodeToTheAPIAfterSigningIn() async throws {
        defer { URLProtocol.unregisterClass(APIStub.self) }
        APIStub.answer = (204, "")
        let model = AuthModel(auth: AuthStub { _ in (200, session("apple-access")) }.api, store: InMemoryTokenStore())
        try await model.signInWithApple(idToken: "id", nonce: "raw", authorizationCode: "code-1")
        #expect(model.state == .signedIn(email: "sam@example.test"))
        #expect(APIStub.request?.method == "POST" && APIStub.request?.path == "/v1/me/apple/tokens")
        #expect(APIStub.request?.body["client"] as? String == "ios")
        #expect(APIStub.request?.body["authorizationCode"] as? String == "code-1")
        #expect(APIStub.authorization == "Bearer apple-access")
    }

    @Test func asksForAnAppleReauthOnlyWhenTheServerCantRevoke() async {
        defer { URLProtocol.unregisterClass(APIStub.self) }
        APIStub.answer = (200, #"{"linked":true,"revocable":false}"#)
        #expect(await model.prepareDeletion() == .appleReauth)
        APIStub.answer = (200, #"{"linked":true,"revocable":true}"#)
        #expect(await model.prepareDeletion() == .ready)
        APIStub.answer = (200, #"{"linked":false,"revocable":false}"#)
        #expect(await model.prepareDeletion() == .ready)
        APIStub.answer = (503, #"{"type":"about:blank","title":"x","status":503,"code":"database_unavailable"}"#)
        #expect(await model.prepareDeletion() == .unavailable)
    }

    @Test func deletesTheAccountWithTheConfirmationAndSignsOut() async {
        defer { URLProtocol.unregisterClass(APIStub.self) }
        APIStub.answer = (202, "")
        let model = model
        #expect(await model.deleteAccount() == .deleted)
        #expect(APIStub.request?.method == "DELETE" && APIStub.request?.path == "/v1/me")
        #expect(APIStub.request?.body["confirmation"] as? String == "DELETE")
        #expect(model.state == .signedOut && store.load() == nil)
    }

    @Test func storingAnAppleCodeReportsTheAPIsAnswer() async {
        defer { URLProtocol.unregisterClass(APIStub.self) }
        APIStub.answer = (409, #"{"type":"about:blank","title":"x","status":409,"code":"apple_account_mismatch"}"#)
        let refused = await model.storeAppleCode("c")
        #expect(!refused)
        APIStub.answer = (204, "")
        let stored = await model.storeAppleCode("c")
        #expect(stored)
    }
}
