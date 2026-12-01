import EnduvaAPIClient
import Foundation

public enum ActivityStreamUploadError: Error, Equatable, Sendable {
    /// `401`: the API refused the session.
    case signedOut
    /// `403`: health-data consent is required.
    case consentRequired
    /// `404`: the activity does not exist live on the server yet (or was deleted).
    case notFound
    /// `400` or `415`: the payload did not match the contract.
    case badRequest
    /// `413`: the stream exceeds the upload or decompressed size limit.
    case payloadTooLarge
    /// Offline, timeout, `429`, `5xx` or unexpected answer. Worth retrying later.
    case unavailable
}

/// Uploads gzip-compressed `enduva-stream-1` JSON streams to `PUT /v1/activities/{id}/streams` (ADR-0003).
public protocol ActivityStreamTransport: Sendable {
    func upload(activityId: UUID, gzipData: Data) async throws(ActivityStreamUploadError)
}

/// Production stream transport backed by the generated `EnduvaAPIClient`.
public struct APIActivityStreamTransport: ActivityStreamTransport {
    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    public func upload(activityId: UUID, gzipData: Data) async throws(ActivityStreamUploadError) {
        let response: Operations.putActivityStreams.Output
        do {
            response = try await client.uploadActivityStreams(
                id: activityId.uuidString.lowercased(),
                gzipData: gzipData
            )
        } catch {
            throw .unavailable
        }
        switch response {
        case .ok:
            return
        case .unauthorized:
            throw .signedOut
        case .forbidden:
            throw .consentRequired
        case .notFound:
            throw .notFound
        case .badRequest, .unsupportedMediaType:
            throw .badRequest
        case .contentTooLarge:
            throw .payloadTooLarge
        default:
            throw .unavailable
        }
    }
}
