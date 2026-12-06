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

private let watchDeviceId = "0b5f8f6e-6c1e-4b7a-9d6a-3d1f1f3b2c4a"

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
        await model.signOut(revoking: .otherDevices)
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

    @Test func theWipeRevokesTheWatchsOwnDeviceWithItsSession() async {
        server.answers = ["POST": (201, deviceSession), "DELETE": (204, "")]
        let (watch, store) = watch(signedIn: false)
        let linked = Date(timeIntervalSince1970: 1_800_000_000)
        await watch.receive(.link(code: String(repeating: "c", count: 43), issuedAt: linked))
        await watch.receive(.signedOut(at: linked.addingTimeInterval(60)))
        #expect(!watch.isSignedIn && store.load() == nil)
        // The last request before the Auth logout is the revocation, with the Watch's own token.
        #expect(server.request?.method == "DELETE" && server.request?.path == "/v1/devices/\(watchDeviceId)")
        #expect(server.authorization == "Bearer \(jwt(email: "sam@example.test"))")
    }

    @Test func aCodeIssuedBeforeTheLatestSignOutIsNeverExchanged() async {
        server.answer = (201, deviceSession)
        let (watch, store) = watch(signedIn: false)
        let signedOut = Date(timeIntervalSince1970: 1_800_000_000)
        // Recorded while the Watch is unlinked.
        await watch.receive(.signedOut(at: signedOut))
        for issued in [signedOut.addingTimeInterval(-60), signedOut] {
            await watch.receive(.link(code: String(repeating: "c", count: 43), issuedAt: issued))
            #expect(server.request == nil && !watch.isSignedIn && watch.status == .failed)
        }
        await watch.receive(.link(code: String(repeating: "c", count: 43), issuedAt: signedOut.addingTimeInterval(1)))
        #expect(watch.isSignedIn && store.load()?.refreshToken == "watch-refresh")
    }

    @Test func anExchangeAnsweredAfterASignOutIsRevokedInsteadOfKept() async throws {
        server.answers = ["POST": (201, deviceSession), "DELETE": (204, "")]
        server.delays = ["POST": 0.5]
        let (watch, store) = watch(signedIn: false)
        let issued = Date(timeIntervalSince1970: 1_800_000_000)
        let exchange = Task { await watch.receive(.link(code: String(repeating: "c", count: 43), issuedAt: issued)) }
        try await Task.sleep(for: .milliseconds(150))
        #expect(watch.status == .linking)
        await watch.receive(.signedOut(at: issued.addingTimeInterval(1)))
        await exchange.value
        #expect(!watch.isSignedIn && store.load() == nil && watch.status == .failed)
        #expect(server.request?.method == "DELETE" && server.request?.path == "/v1/devices/\(watchDeviceId)")
        #expect(server.authorization == "Bearer \(jwt(email: "sam@example.test"))")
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

@MainActor @Suite struct PhoneWatchLinkStateTests {
    private struct Unavailable: Error {}

    @Test func keepsTheLatestSignOutUntilWatchConnectivityTakesIt() {
        let outbox = WatchSignOutOutbox(defaults: UserDefaults(suiteName: UUID().uuidString)!)
        let first = Date(timeIntervalSince1970: 1_800_000_000)
        outbox.record(first)
        outbox.record(first.addingTimeInterval(-60))
        #expect(outbox.pending == first)

        // Not activated yet, or the update failed: still pending.
        outbox.flush { _ in throw Unavailable() }
        #expect(outbox.pending == first)

        // A retry publishes the original time, not the time of the retry.
        var published: [WatchLinkMessage] = []
        outbox.flush { published.append($0) }
        #expect(published == [.signedOut(at: first)] && outbox.pending == nil)
        outbox.flush { published.append($0) }
        #expect(published.count == 1)
    }

    @Test func survivesARelaunch() {
        let defaults = UserDefaults(suiteName: UUID().uuidString)!
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        WatchSignOutOutbox(defaults: defaults).record(at)
        #expect(WatchSignOutOutbox(defaults: defaults).pending == at)
    }

    @Test func handsOutCodesOnlyInAWindowTheUserOpened() {
        var now = Date(timeIntervalSince1970: 1_800_000_000)
        let window = WatchLinkWindow { now }
        #expect(!window.isOpen)
        window.open()
        #expect(window.isOpen)
        now += WatchLinkWindow.duration - 1
        #expect(window.isOpen)
        now += 1
        #expect(!window.isOpen)
        window.open()
        window.close()
        #expect(!window.isOpen)
    }

    @Test func aRevokedWatchAskingAgainInTheSameWindowGetsNoCode() async {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let window = WatchLinkWindow { now }
        let code = WatchLinkMessage.link(code: "first", issuedAt: now)
        window.open()
        // The Watch links with the window's code ...
        #expect(await window.issue { code } == code)
        // ... is revoked (here or on another device) and clears its session, then asks again before the window would
        // have expired: no code without a new action on the iPhone.
        var created = false
        let again = await window.issue {
            created = true
            return code
        }
        #expect(again == .unavailable)
        #expect(!created)
        #expect(!window.isOpen)
        window.open()
        #expect(await window.issue { code } == code)
    }

    @Test func aFailedIssueKeepsTheWindowUnlessItWasClosedMeanwhile() async {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let window = WatchLinkWindow { now }
        window.open()
        #expect(await window.issue { .unavailable } == .unavailable)
        #expect(window.isOpen)
        // A sign-out while the code is being created isn't undone by the failure.
        let failed = await window.issue {
            window.close()
            return .unavailable
        }
        #expect(failed == .unavailable)
        #expect(!window.isOpen)
    }

    @Test func aCodeCreatedWhileASignOutClosedTheWindowNeverReachesTheWatch() async {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let window = WatchLinkWindow { now }
        window.open()
        // The API answers with a code after the sign-out closed the window during the request.
        let late = await window.issue {
            window.close()
            return .link(code: "late", issuedAt: now)
        }
        #expect(late == .unavailable)
        #expect(!window.isOpen)
    }
}
