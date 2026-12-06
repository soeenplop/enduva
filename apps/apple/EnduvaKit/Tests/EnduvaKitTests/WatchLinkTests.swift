import Foundation
import Testing

@testable import EnduvaKit

@Suite struct WatchLinkMessageTests {
    @Test func roundTripsEveryMessageAsAPropertyList() throws {
        let time = Date(timeIntervalSince1970: 1_800_000_000.5)
        for message in [
            WatchLinkMessage.requestLink, .link(code: String(repeating: "A", count: 43), issuedAt: time), .unavailable,
            .signedOut(at: time),
        ] {
            #expect(PropertyListSerialization.propertyList(message.dictionary, isValidFor: .binary))
            #expect(WatchLinkMessage(message.dictionary) == message)
        }
    }

    @Test func ignoresForeignOrIncompleteDictionaries() {
        #expect(WatchLinkMessage([:]) == nil)
        #expect(WatchLinkMessage(["enduva.watchLink": "link", "time": 1.0]) == nil)
        #expect(WatchLinkMessage(["enduva.watchLink": "signedOut"]) == nil)
        #expect(WatchLinkMessage(["enduva.watchLink": "wipeEverything"]) == nil)
    }

    @Test func readsTheAddressFromTheAccessToken() {
        let payload = Data(#"{"sub":"u","email":"sam@example.test"}"#.utf8).base64EncodedString()
            .replacingOccurrences(of: "=", with: "")
        #expect(AuthModel.email(inAccessToken: "h.\(payload).s") == "sam@example.test")
        #expect(AuthModel.email(inAccessToken: "not-a-jwt").isEmpty)
    }
}

/// A token whose payload carries `email`, as Auth issues it.
private func jwt(email: String) -> String {
    let payload = Data(#"{"email":"\#(email)"}"#.utf8).base64EncodedString().replacingOccurrences(of: "=", with: "")
    return "header.\(payload).signature"
}

private let deviceSession = #"""
    {"deviceId":"0b5f8f6e-6c1e-4b7a-9d6a-3d1f1f3b2c4a","accessToken":"\#(jwt(email: "sam@example.test"))","refreshToken":"watch-refresh","expiresAt":"2099-01-01T00:00:00.000Z"}
    """#

/// In the API suite: each test has its own `APIStub.Server`.
extension APIClientTests {
    private func watch(signedIn: Bool) -> (WatchDeviceSession, InMemoryTokenStore) {
        let store = signedIn ? store : InMemoryTokenStore()
        let defaults = UserDefaults(suiteName: UUID().uuidString)!
        let auth = AuthModel(auth: AuthStub { _ in (204, "") }.api(server.config), store: store)
        return (WatchDeviceSession(auth: auth, defaults: defaults, deviceName: "Test Watch"), store)
    }

    @Test func theIPhoneCreatesALinkCodeWithItsSession() async {
        let code = String(repeating: "c", count: 43)
        server.answer = (201, #"{"code":"\#(code)","expiresAt":"2099-01-01T00:00:00.000Z"}"#)
        let issued = Date(timeIntervalSince1970: 1_800_000_000)
        #expect(await model.createWatchLink(now: issued) == .link(code: code, issuedAt: issued))
        #expect(server.request?.method == "POST" && server.request?.path == "/v1/devices/link")
        #expect(server.authorization == "Bearer access")
    }

    @Test func aRefusedLinkCodeIsUnavailableAndA401SignsTheIPhoneOut() async {
        server.answer = (403, #"{"type":"about:blank","title":"Forbidden","status":403,"code":"forbidden"}"#)
        let model = model
        #expect(await model.createWatchLink() == .unavailable)
        #expect(model.state != .signedOut)
        server.answer = (401, #"{"type":"about:blank","title":"Unauthorized","status":401,"code":"unauthorized"}"#)
        #expect(await model.createWatchLink() == .unavailable)
        #expect(model.state == .signedOut && store.load() == nil)
    }

    @Test func theIPhonesSignOutRevokesItsDevicesWithTheSameBearer() async {
        server.answer = (204, "")
        let model = model
        var ended = 0
        model.onSessionEnded = { ended += 1 }
        await model.signOut(revokingDevices: true)
        #expect(server.request?.method == "POST" && server.request?.path == "/v1/devices/revoke-all")
        #expect(server.authorization == "Bearer access")
        #expect(model.state == .signedOut && store.load() == nil && ended == 1)
    }

    @Test func theWatchExchangesACodeForItsOwnSession() async {
        server.answer = (201, deviceSession)
        let (watch, store) = watch(signedIn: false)
        await watch.receive(.link(code: String(repeating: "c", count: 43), issuedAt: Date()))
        #expect(server.request?.path == "/v1/devices/exchange" && server.authorization == nil)
        #expect(server.request?.body["code"] as? String == String(repeating: "c", count: 43))
        #expect(server.request?.body["name"] as? String == "Test Watch")
        #expect(watch.auth.state == .signedIn(email: "sam@example.test") && watch.status == .idle)
        #expect(store.load()?.refreshToken == "watch-refresh")
    }

    @Test func aFailedExchangeKeepsTheWatchSignedOut() async {
        server.answer = (
            400, #"{"type":"about:blank","title":"Bad Request","status":400,"code":"link_code_invalid"}"#
        )
        let (watch, store) = watch(signedIn: false)
        await watch.receive(.link(code: String(repeating: "c", count: 43), issuedAt: Date()))
        #expect(watch.auth.state == .signedOut && store.load() == nil && watch.status == .failed)
    }

    @Test func aSignedInWatchIgnoresLinkCodes() async {
        let (watch, store) = watch(signedIn: true)
        await watch.receive(.link(code: String(repeating: "c", count: 43), issuedAt: Date()))
        #expect(server.request == nil && store.load()?.accessToken == "access")
    }

    @Test func theIPhonesSignOutWipesOnlyASessionLinkedBeforeIt() async {
        server.answer = (201, deviceSession)
        let (watch, store) = watch(signedIn: false)
        let linked = Date(timeIntervalSince1970: 1_800_000_000)
        await watch.receive(.link(code: String(repeating: "c", count: 43), issuedAt: linked))
        // A sign-out from before this link (a stale application context) leaves the new session alone.
        await watch.receive(.signedOut(at: linked.addingTimeInterval(-60)))
        #expect(watch.isSignedIn)
        await watch.receive(.signedOut(at: linked.addingTimeInterval(60)))
        #expect(!watch.isSignedIn && store.load() == nil)
    }

    @Test func aRevokedWatchWipesItselfWhenTheAPIRefusesIt() async {
        server.answer = (
            401, #"{"type":"about:blank","title":"Unauthorized","status":401,"code":"device_revoked"}"#
        )
        let (watch, store) = watch(signedIn: true)
        var wiped = false
        watch.auth.onSessionEnded = { wiped = true }
        await watch.verify()
        #expect(!watch.isSignedIn && store.load() == nil && wiped)
    }

    @Test func anOfflineWatchKeepsItsSession() async {
        server.answer = (
            503,
            #"{"type":"about:blank","title":"Service Unavailable","status":503,"code":"database_unavailable"}"#
        )
        let (watch, store) = watch(signedIn: true)
        await watch.verify()
        #expect(watch.isSignedIn && store.load() != nil)
    }
}
