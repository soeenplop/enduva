import EnduvaAPIClient
import Foundation

/// What deleting the account needs first (task 0.14). An Apple account whose authorization the server can't revoke
/// yet re-authenticates with Apple, and the app sends the new code with `storeAppleCode`.
public enum DeletionPreparation: Sendable, Equatable {
    /// Nothing: no Apple identity, or the server holds an Apple token.
    case ready
    /// Re-authenticate with Apple, then `storeAppleCode`. If that fails, the user removes Enduva under Apple ID →
    /// Sign in with Apple themselves.
    case appleReauth
    case signedOut
    case unavailable
}

public enum DeletionResult: Sendable, Equatable {
    /// The account is disabled and its data goes in the background; the app is signed out.
    case deleted
    case signedOut
    case unavailable
}

extension AuthModel {
    /// Asks the API whether the account signs in with Apple and whether that can be revoked on deletion.
    public func prepareDeletion() async -> DeletionPreparation {
        guard let response = try? await client().getAppleStatus() else { return .unavailable }
        switch response {
        case .ok(let ok):
            guard let status = try? ok.body.json else { return .unavailable }
            return status.linked && !status.revocable ? .appleReauth : .ready
        case .unauthorized:
            sessionRejected()
            return .signedOut
        default:
            return .unavailable
        }
    }

    /// Hands an Apple authorization code from this app (bundle ID client) to the API, which redeems it with Apple and
    /// keeps the refresh token. True if the API stored it.
    public func storeAppleCode(_ authorizationCode: String) async -> Bool {
        let grant = Components.Schemas.AppleTokenGrant(client: .ios, authorizationCode: authorizationCode)
        guard let response = try? await client().storeAppleToken(body: .json(grant)) else { return false }
        if case .noContent = response { return true }
        return false
    }

    /// Deletes the account (`DELETE /v1/me`), after the user confirmed. On success, or if the API already refuses the
    /// session, the local session ends and nothing of it is kept.
    public func deleteAccount() async -> DeletionResult {
        guard let response = try? await client().deleteMe(body: .json(.init(confirmation: .DELETE))) else {
            return .unavailable
        }
        switch response {
        case .accepted:
            sessionRejected()
            return .deleted
        case .unauthorized:
            sessionRejected()
            return .signedOut
        default:
            return .unavailable
        }
    }
}
