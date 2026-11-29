import Foundation

/// Where a build signs in and which API it talks to. The values come from the build configuration's xcconfig through
/// the app's Info.plist (`Config/Debug.xcconfig`: the local stack, `Config/Release.xcconfig`: production). All of them
/// are public: the publishable key and the Turnstile site key are sent to every browser too.
public struct AppConfig: Sendable, Equatable {
    /// The Supabase project URL; Auth lives under `/auth/v1`.
    public let supabaseURL: URL
    /// Sent as `apikey` to Auth.
    public let publishableKey: String
    public let api: APIEnvironment
    /// The web app's origin. The Turnstile widget runs in a page with this origin, which its site key allows.
    public let webOrigin: URL
    public let turnstileSiteKey: String
    /// Where Auth sends the browser back after an OAuth sign-in. It must be on Auth's redirect allow-list
    /// (`supabase/config.toml` locally; docs/plan/06-deployment.md for production).
    public let oauthCallbackURL: URL

    public init(
        supabaseURL: URL, publishableKey: String, api: APIEnvironment, webOrigin: URL, turnstileSiteKey: String,
        oauthCallbackURL: URL
    ) {
        self.supabaseURL = supabaseURL
        self.publishableKey = publishableKey
        self.api = api
        self.webOrigin = webOrigin
        self.turnstileSiteKey = turnstileSiteKey
        self.oauthCallbackURL = oauthCallbackURL
    }

    /// The Info.plist keys `Config/Enduva-Info.plist` fills from the xcconfig.
    enum Key: String, CaseIterable {
        case supabaseURL = "EnduvaSupabaseURL"
        case publishableKey = "EnduvaSupabasePublishableKey"
        case apiBaseURL = "EnduvaAPIBaseURL"
        case webOrigin = "EnduvaWebOrigin"
        case turnstileSiteKey = "EnduvaTurnstileSiteKey"
        case oauthCallbackURL = "EnduvaOAuthCallbackURL"
    }

    /// Reads the configuration from an Info.plist dictionary; nil if a value is missing or not a URL where one
    /// belongs.
    public init?(info: [String: Any]) {
        func string(_ key: Key) -> String? {
            (info[key.rawValue] as? String).flatMap { $0.isEmpty ? nil : $0 }
        }
        func url(_ key: Key) -> URL? {
            string(key).flatMap { URL(string: $0) }.flatMap { $0.scheme == nil ? nil : $0 }
        }
        guard let supabaseURL = url(.supabaseURL), let publishableKey = string(.publishableKey),
            let apiBaseURL = url(.apiBaseURL), let webOrigin = url(.webOrigin),
            let turnstileSiteKey = string(.turnstileSiteKey), let oauthCallbackURL = url(.oauthCallbackURL)
        else { return nil }
        self.init(
            supabaseURL: supabaseURL, publishableKey: publishableKey, api: APIEnvironment(baseURL: apiBaseURL),
            webOrigin: webOrigin, turnstileSiteKey: turnstileSiteKey, oauthCallbackURL: oauthCallbackURL)
    }
}
