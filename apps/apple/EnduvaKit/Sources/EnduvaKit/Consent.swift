import EnduvaAPIClient
import Foundation
import Observation

public typealias Consent = Components.Schemas.Consent
public typealias ConsentPurpose = Components.Schemas.ConsentPurpose

extension ConsentPurpose {
    /// The consent text version this app shows (`consentVersions` in @enduva/contracts). The texts are DRAFTS pending
    /// owner approval (docs/privacy/consent-texts.md). A new wording gets new string keys ending in the new version
    /// (the app's `ConsentViews.swift`), and the version here changes with it; the API refuses grants of any other.
    public var textVersion: String {
        switch self {
        case .health_data, .ai_nutrition, .ai_coach: "2026-11-draft"
        }
    }
}

/// The user's consents, one decision per purpose (task 0.13a). Giving and withdrawing each take one request.
@MainActor @Observable
public final class ConsentsModel {
    public enum Failure: Equatable, Sendable {
        /// The API or Auth can't be reached, or answered something else. Worth a retry.
        case unavailable
        /// The API wants a newer text than this app shows: the app needs an update.
        case outdatedText
    }

    public private(set) var consents: [ConsentPurpose: Consent] = [:]
    /// Whether the server's list has arrived. Until then a purpose's state is unknown, not "not given".
    public private(set) var loaded = false
    public private(set) var failure: Failure?
    public private(set) var pending: Set<ConsentPurpose> = []

    private let auth: AuthModel
    /// One rule for every read (refresh or recovery): a read may set a purpose only if, when it started, no write of
    /// that purpose was in flight, no write of it started after the read did, and no newer read or write already set
    /// it. Otherwise the purpose stays as it is, which after a failed write means unknown. `clock` orders the events.
    @ObservationIgnored private var clock = 0
    /// Writes in flight per purpose, so one response can't clear the guard for another.
    @ObservationIgnored private var writing: [ConsentPurpose: Int] = [:]
    @ObservationIgnored private var lastWriteStart: [ConsentPurpose: Int] = [:]
    /// When the purpose's shown state was set (by a read's start or a write's answer).
    @ObservationIgnored private var setAt: [ConsentPurpose: Int] = [:]
    /// `set` calls per purpose, so `pending` lasts until the last one (with its recovery read) is done.
    @ObservationIgnored private var active: [ConsentPurpose: Int] = [:]
    /// The auth session the shown state belongs to. A read or write answered after the session ended or switched
    /// accounts is dropped, and another session's state never allows use.
    @ObservationIgnored private var stateSession: UUID?

    public init(auth: AuthModel) {
        self.auth = auth
    }

    public func isGranted(_ purpose: ConsentPurpose) -> Bool { consents[purpose]?.granted == true }

    /// Whether data of this purpose may be used right now: known to be given, with no change of it in flight. A pending
    /// write (such as a withdrawal the user just started) or an unknown state never counts as given.
    public func allowsUse(_ purpose: ConsentPurpose) -> Bool {
        stateSession == auth.sessionId && !pending.contains(purpose) && isGranted(purpose)
    }

    public func load() async {
        let session = auth.sessionId
        bind(to: session)
        clock += 1
        let start = clock
        let blocked = Set(writing.filter { $0.value > 0 }.keys)
        let response = try? await auth.sessionClient(forSession: session).listConsents()
        guard auth.isSessionActive(session), stateSession == session else { return }
        guard let response else { return failure = .unavailable }
        switch response {
        case .ok(let ok):
            guard let list = try? ok.body.json.consents else { return failure = .unavailable }
            for consent in list {
                let purpose = consent.purpose
                guard !blocked.contains(purpose), lastWriteStart[purpose, default: 0] < start,
                    setAt[purpose, default: 0] < start
                else { continue }
                consents[purpose] = consent
                setAt[purpose] = start
            }
            loaded = true
            failure = nil
        case .unauthorized: auth.sessionRejected()
        default: failure = .unavailable
        }
    }

    /// Gives (for the text this app shows) or withdraws one purpose. After a failed write the purpose is unknown (the
    /// write may have reached the server) and the list is read again; it stays unknown if that read fails too.
    public func set(_ purpose: ConsentPurpose, granted: Bool) async {
        pending.insert(purpose)
        active[purpose, default: 0] += 1
        defer {
            active[purpose, default: 0] -= 1
            if active[purpose] == 0 { pending.remove(purpose) }
        }
        clock += 1
        lastWriteStart[purpose] = clock
        writing[purpose, default: 0] += 1
        let failed = await write(purpose, granted: granted) == .unavailable
        writing[purpose, default: 0] -= 1
        guard failed else { return }
        // The write may have reached the server: the state is unknown until an eligible read returns it.
        consents[purpose] = nil
        await load()
        failure = .unavailable
    }

    /// Starts over when the session changed: nothing of another account's state is kept.
    private func bind(to session: UUID) {
        guard stateSession != session else { return }
        consents = [:]
        setAt = [:]
        loaded = false
        stateSession = session
    }

    public var activeSession: UUID? { auth.isSessionActive(auth.sessionId) ? auth.sessionId : nil }

    /// Whether the server sent this purpose's state. Unknown is never "not given".
    public func isKnown(_ purpose: ConsentPurpose) -> Bool { consents[purpose] != nil }

    /// Whether this session's loaded state says the purpose isn't given, with no change of it in flight. An unknown or
    /// pending state is never "withdrawn": work kept on the device for it must wait, not be deleted.
    public func isWithdrawn(_ purpose: ConsentPurpose) -> Bool {
        stateSession == auth.sessionId && !pending.contains(purpose) && consents[purpose]?.granted == false
    }

    private func write(_ purpose: ConsentPurpose, granted: Bool) async -> Failure? {
        let update = Components.Schemas.ConsentUpdate(
            granted: granted, consentVersion: granted ? purpose.textVersion : nil, source: .ios)
        let session = auth.sessionId
        bind(to: session)
        let response = try? await auth.sessionClient(forSession: session).updateConsent(
            path: .init(purpose: purpose), body: .json(update))
        // An answer for an ended session is not this session's state.
        guard auth.isSessionActive(session), stateSession == session else { return nil }
        guard let response else {
            failure = .unavailable
            return failure
        }
        switch response {
        case .ok(let ok):
            guard let consent = try? ok.body.json else {
                failure = .unavailable
                return failure
            }
            consents[purpose] = consent
            clock += 1
            setAt[purpose] = clock
            failure = nil
        case .conflict: failure = .outdatedText
        case .unauthorized:
            auth.sessionRejected()
            return nil
        default: failure = .unavailable
        }
        return failure
    }
}
