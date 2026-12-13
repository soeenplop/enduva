import Foundation
import HTTPTypes
import OpenAPIRuntime
import OpenAPIURLSession

#if canImport(FoundationNetworking)
    // `URLSession` lives here on Linux, where CI builds and tests the client.
    import FoundationNetworking
#endif

/// Sets `Authorization: Bearer <token>` on every request. The generator declares the spec's `bearer` scheme but does
/// not apply it. The token is asked for per request, so the app can hand out a refreshed one; `nil` sends none
/// (enough for the public health routes). `admit` runs after the token is in hand, right before the request is sent,
/// and throws to stop it (e.g. the session ended or consent was withdrawn while a token refresh was awaited).
public struct BearerTokenMiddleware: ClientMiddleware {
    private let accessToken: @Sendable () async throws -> String?
    private let admit: (@Sendable (_ operationID: String) async throws -> Void)?

    public init(
        accessToken: @escaping @Sendable () async throws -> String?,
        admit: (@Sendable (_ operationID: String) async throws -> Void)? = nil
    ) {
        self.accessToken = accessToken
        self.admit = admit
    }

    public func intercept(
        _ request: HTTPRequest,
        body: HTTPBody?,
        baseURL: URL,
        operationID: String,
        next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        var request = request
        if let token = try await accessToken() {
            request.headerFields[.authorization] = "Bearer \(token)"
        }
        try await admit?(operationID)
        return try await next(request, body, baseURL)
    }
}

extension Client {
    /// The generated client for the API at `serverURL` (e.g. `https://api.example.com`), authenticated with the
    /// user's access token, with entity tags sent unencoded (`EntityTagHeaderMiddleware`). Timestamps come with or
    /// without a fraction, which neither of the runtime's ISO 8601 transcoders reads both of (`EnduvaDateTranscoder`).
    /// `timeout` raises how long a request may wait for data (default 60 s), for slow endpoints such as the coach chat.
    public static func enduva(
        serverURL: URL,
        timeout: TimeInterval,
        accessToken: @escaping @Sendable () async throws -> String?,
        admit: (@Sendable (_ operationID: String) async throws -> Void)? = nil
    ) -> Client {
        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = timeout
        let session = URLSession(configuration: configuration)
        return enduva(
            serverURL: serverURL, transport: URLSessionTransport(configuration: .init(session: session)),
            accessToken: accessToken, admit: admit)
    }

    public static func enduva(
        serverURL: URL,
        transport: any ClientTransport = URLSessionTransport(),
        accessToken: @escaping @Sendable () async throws -> String?,
        admit: (@Sendable (_ operationID: String) async throws -> Void)? = nil
    ) -> Client {
        Client(
            serverURL: serverURL,
            configuration: Configuration(dateTranscoder: EnduvaDateTranscoder()),
            transport: transport,
            middlewares: [
                BearerTokenMiddleware(accessToken: accessToken, admit: admit), EntityTagHeaderMiddleware(),
            ]
        )
    }

    /// Uploads a gzip-compressed `enduva-stream-1` JSON payload (`PUT /v1/activities/{id}/streams`, ADR-0003).
    public func uploadActivityStreams(id: String, gzipData: Data) async throws -> Operations.putActivityStreams.Output {
        try await putActivityStreams(path: .init(id: id), body: .application_gzip(HTTPBody(gzipData)))
    }
}

/// Unwraps `OpenAPIRuntime.ClientError` to expose errors thrown by middleware (e.g. session-ended guards).
public func unwrapAPIClientError(_ error: any Error) -> any Error {
    (error as? ClientError)?.underlyingError ?? error
}
