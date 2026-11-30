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
    /// Bumped when a change starts and when its request returns; `touched` keeps the value per purpose (its write
    /// generation). A load applies a purpose only if it started after that purpose's latest write generation, so a
    /// snapshot taken before or during a grant or withdrawal never overwrites it.
    @ObservationIgnored private var revision = 0
    @ObservationIgnored private var touched: [ConsentPurpose: Int] = [:]

    public init(auth: AuthModel) {
        self.auth = auth
    }

    public func isGranted(_ purpose: ConsentPurpose) -> Bool { consents[purpose]?.granted == true }

    public func load() async {
        let start = revision
        guard let response = try? await auth.client().listConsents() else { return failure = .unavailable }
        switch response {
        case .ok(let ok):
            guard let list = try? ok.body.json.consents else { return failure = .unavailable }
            for consent in list where touched[consent.purpose, default: -1] <= start {
                consents[consent.purpose] = consent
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
        touch(purpose)
        defer { pending.remove(purpose) }
        let failed = await write(purpose, granted: granted) == .unavailable
        // The write's generation ends here, before any recovery read: a load that started earlier (during the write)
        // may predate it and never applies this purpose; only loads from now on do.
        touch(purpose)
        guard failed else { return }
        // The write may have reached the server: the old state is no longer known, until a read returns it.
        consents[purpose] = nil
        await load()
        failure = .unavailable
    }

    /// Whether the server sent this purpose's state. Unknown is never "not given".
    public func isKnown(_ purpose: ConsentPurpose) -> Bool { consents[purpose] != nil }

    private func write(_ purpose: ConsentPurpose, granted: Bool) async -> Failure? {
        let update = Components.Schemas.ConsentUpdate(
            granted: granted, consentVersion: granted ? purpose.textVersion : nil, source: .ios)
        guard
            let response = try? await auth.client().updateConsent(
                path: .init(purpose: purpose), body: .json(update))
        else {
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
            failure = nil
        case .conflict: failure = .outdatedText
        case .unauthorized:
            auth.sessionRejected()
            return nil
        default: failure = .unavailable
        }
        return failure
    }

    private func touch(_ purpose: ConsentPurpose) {
        revision += 1
        touched[purpose] = revision
    }
}
