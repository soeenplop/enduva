import EnduvaAPIClient
import Foundation

/// The signed-in user's profile, as `GET /v1/me` returns it.
public typealias Profile = Components.Schemas.Me

public enum ProfileResult: Sendable {
    case loaded(Profile)
    /// The API refused the session (`401`, e.g. `device_revoked`): the app is signed out now.
    case signedOut
    /// The API or Auth can't be reached, or answered something else. Worth a retry.
    case unavailable
}

extension AuthModel {
    /// Loads the profile with this session's token. A `401` ends the session here, so the app shows sign-in again
    /// and keeps nothing of it, as the web app does.
    public func loadProfile() async -> ProfileResult {
        guard let response = try? await client().getMe() else { return .unavailable }
        switch response {
        case .ok(let ok):
            guard let profile = try? ok.body.json else { return .unavailable }
            return .loaded(profile)
        case .unauthorized:
            sessionRejected()
            return .signedOut
        default:
            return .unavailable
        }
    }
}
