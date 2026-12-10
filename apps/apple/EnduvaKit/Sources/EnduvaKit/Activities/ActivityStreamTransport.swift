import EnduvaAPIClient
import Foundation

public enum ActivityStreamUploadError: Error, Equatable, Sendable {
    /// `401` or session switched/ended: the API refused the session or the bound session ended.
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

/// Summary of an existing stream already stored on the server for an activity (`GET /v1/activities/{id}`).
public struct RemoteActivityStreamInfo: Equatable, Sendable {
    public let channels: Set<String>
    public let sampleCount: Int
    public let hasRoutePolyline: Bool

    public init(channels: Set<String>, sampleCount: Int, hasRoutePolyline: Bool) {
        self.channels = channels
        self.sampleCount = sampleCount
        self.hasRoutePolyline = hasRoutePolyline
    }
}

/// Uploads gzip-compressed `enduva-stream-1` JSON streams to `PUT /v1/activities/{id}/streams` (ADR-0003) and reads
/// existing samples so imports can preserve coverage from other devices.
public protocol ActivityStreamTransport: Sendable {
    func upload(activityId: UUID, gzipData: Data) async throws(ActivityStreamUploadError)
    func existingStream(activityId: UUID) async throws(ActivityStreamUploadError) -> ActivityStreamPayload?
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
            let underlying = unwrapAPIClientError(error)
            if underlying is AuthSessionError { throw .signedOut }
            if underlying is HealthDataSendGate.Refused { throw .consentRequired }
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

    public func existingStream(activityId: UUID) async throws(ActivityStreamUploadError) -> ActivityStreamPayload? {
        let response: Operations.getActivityStreams.Output
        do {
            response = try await client.getActivityStreams(path: .init(id: activityId.uuidString.lowercased()))
        } catch {
            if unwrapAPIClientError(error) is AuthSessionError { throw .signedOut }
            throw .unavailable
        }
        switch response {
        case .ok(let ok):
            // The generated client exposes the full JSON as additional properties.
            guard let json = try? JSONEncoder().encode(ok.body.json),
                let stream = try? JSONDecoder().decode(ActivityStreamPayload.self, from: json),
                stream.isValid
            else { throw .unavailable }
            return stream
        case .unauthorized:
            throw .signedOut
        case .forbidden:
            throw .consentRequired
        case .notFound:
            // A missing object, a missing stream and a missing activity all return 404 from the stream endpoint.
            guard try await existingStreamInfo(activityId: activityId) == nil else { throw .unavailable }
            return nil
        default:
            throw .unavailable
        }
    }

    public func existingStreamInfo(activityId: UUID) async throws(ActivityStreamUploadError)
        -> RemoteActivityStreamInfo?
    {
        let response: Operations.getActivity.Output
        do {
            response = try await client.getActivity(path: .init(id: activityId.uuidString.lowercased()))
        } catch {
            if unwrapAPIClientError(error) is AuthSessionError { throw .signedOut }
            throw .unavailable
        }
        switch response {
        case .ok(let ok):
            guard let activity = try? ok.body.json else { throw .unavailable }
            guard let streams = activity.streams else { return nil }
            let channels = Set(streams.channels.map(\.rawValue))
            return RemoteActivityStreamInfo(
                channels: channels,
                sampleCount: streams.sampleCount,
                hasRoutePolyline: streams.routePolyline != nil
            )
        case .unauthorized:
            throw .signedOut
        case .notFound:
            throw .notFound
        default:
            throw .unavailable
        }
    }
}
