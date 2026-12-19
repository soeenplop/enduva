import EnduvaAPIClient
import Foundation

/// The signed-in user's profile, as `GET /v1/me` returns it.
public typealias Profile = Components.Schemas.Me

/// Body data such as the height is health data (#516): it is shown and edited only while the `health_data` consent is
/// granted, whatever a profile read earlier (or a cache) still holds.
public enum HealthDataGate {
    public static func height(_ heightCm: Double?, granted: Bool) -> Double? {
        granted ? heightCm : nil
    }
}

public enum ProfileResult: Sendable {
    /// The profile and its `ETag`, which an update sends back in `If-Match`.
    case loaded(Profile, etag: String)
    /// The API refused the session (`401`, e.g. `device_revoked`): the app is signed out now.
    case signedOut
    /// The API or Auth can't be reached, or answered something else. Worth a retry.
    case unavailable
}

public enum ProfileSave: Sendable, Equatable {
    case saved
    /// Changed elsewhere since it was loaded (`412`): reload, then try again.
    case conflict
    /// Body data without the health-data consent (`403 consent_required`).
    case consentRequired
    case signedOut
    case unavailable
}

extension AuthModel {
    /// Loads the profile with this session's token. A `401` ends the session here, so the app shows sign-in again
    /// and keeps nothing of it, as the web app does.
    public func loadProfile() async -> ProfileResult {
        await loadProfile(forSession: sessionId)
    }

    /// Loads the profile with `session`'s token only: nothing is sent once that session has ended, and a `401` that
    /// arrives after another session started leaves that newer session signed in.
    public func loadProfile(forSession session: UUID) async -> ProfileResult {
        guard let response = try? await sessionClient(forSession: session).getMe() else { return .unavailable }
        switch response {
        case .ok(let ok):
            guard let profile = try? ok.body.json else { return .unavailable }
            return .loaded(profile, etag: ok.headers.ETag)
        case .unauthorized:
            sessionRejected(session)
            return .signedOut
        default:
            return .unavailable
        }
    }

    /// Updates the profile if it is still at `etag`.
    public func updateProfile(_ update: ProfileUpdate, etag: String, consents: ConsentsModel? = nil) async
        -> ProfileSave
    {
        let session = sessionId
        let client = sessionClient(
            forSession: session,
            admit: { [weak self] _ in
                try await MainActor.run {
                    guard self?.isSessionActive(session) == true else { throw CancellationError() }
                    if update.heightCm != nil, let consents, !consents.isGranted(.health_data) {
                        throw CancellationError()
                    }
                }
            })
        guard
            let response = try? await client.updateMe(
                headers: .init(If_hyphen_Match: etag), body: .json(update))
        else { return .unavailable }
        switch response {
        case .ok: return .saved
        case .preconditionFailed: return .conflict
        case .forbidden: return .consentRequired
        case .unauthorized:
            sessionRejected(session)
            return .signedOut
        default: return .unavailable
        }
    }
}
