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
    public private(set) var failure: Failure?
    public private(set) var pending: Set<ConsentPurpose> = []

    private let auth: AuthModel

    public init(auth: AuthModel) {
        self.auth = auth
    }

    public func isGranted(_ purpose: ConsentPurpose) -> Bool { consents[purpose]?.granted == true }

    public func load() async {
        guard let response = try? await auth.client().listConsents() else { return failure = .unavailable }
        switch response {
        case .ok(let ok):
            guard let list = try? ok.body.json.consents else { return failure = .unavailable }
            consents = Dictionary(list.map { ($0.purpose, $0) }, uniquingKeysWith: { $1 })
            failure = nil
        case .unauthorized: auth.sessionRejected()
        default: failure = .unavailable
        }
    }

    /// Gives (for the text this app shows) or withdraws one purpose.
    public func set(_ purpose: ConsentPurpose, granted: Bool) async {
        pending.insert(purpose)
        defer { pending.remove(purpose) }
        let update = Components.Schemas.ConsentUpdate(
            granted: granted, consentVersion: granted ? purpose.textVersion : nil, source: .ios)
        guard
            let response = try? await auth.client().updateConsent(
                path: .init(purpose: purpose), body: .json(update))
        else { return failure = .unavailable }
        switch response {
        case .ok(let ok):
            guard let consent = try? ok.body.json else { return failure = .unavailable }
            consents[purpose] = consent
            failure = nil
        case .conflict: failure = .outdatedText
        case .unauthorized: auth.sessionRejected()
        default: failure = .unavailable
        }
    }
}
