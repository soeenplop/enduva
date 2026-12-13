import EnduvaAPIClient
import Foundation

/// The API an app build talks to. Production is the only environment until staging exists (T22, T25).
public struct APIEnvironment: Sendable, Equatable {
    public let baseURL: URL

    public init(baseURL: URL) {
        self.baseURL = baseURL
    }

    public static let production = APIEnvironment(baseURL: URL(string: "https://api.enduva.de")!)

    /// The generated client for this environment, sending the user's access token on every request. `admit` runs
    /// right before each request is sent and throws to stop it (`BearerTokenMiddleware`). `timeout` raises how long a
    /// request may wait for data, for slow endpoints such as the coach chat.
    public func client(
        timeout: TimeInterval? = nil,
        accessToken: @escaping @Sendable () async throws -> String?,
        admit: (@Sendable (_ operationID: String) async throws -> Void)? = nil
    ) -> Client {
        if let timeout {
            return Client.enduva(serverURL: baseURL, timeout: timeout, accessToken: accessToken, admit: admit)
        }
        return Client.enduva(serverURL: baseURL, accessToken: accessToken, admit: admit)
    }
}
