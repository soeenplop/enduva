import EnduvaAPIClient
import Foundation

/// Reading an activity's detail failed: offline, signed out or an unexpected answer, or (`consentRequired`) the
/// server hides the activity because the user has no active `health_data` consent (`403`).
public struct ActivityDetailUnavailable: Error, Equatable, Sendable {
    public let consentRequired: Bool

    public init(consentRequired: Bool = false) {
        self.consentRequired = consentRequired
    }
}

/// Reads the activity detail's stream preview and training load from `GET /v1/activities/{id}`.
public struct APIActivityDetailSource: Sendable {
    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    /// Only the segments outside the owner's privacy zones. Previewing never publishes a share.
    public func routeSegments(activityId: UUID) async throws -> [[RoutePoint]] {
        let response = try await client.previewActivityShare(
            path: .init(id: activityId.uuidString.lowercased()),
            body: .json(.init(includeRoute: true, includeHeartRate: false)))
        guard case .ok(let ok) = response else { return [] }
        return try Self.decodeSegments(ok.body.json.segmentPolylines)
    }

    static func decodeSegments(_ segments: [String]) -> [[RoutePoint]] {
        segments.map(Polyline.decode).filter { $0.count > 1 }
    }

    /// Server-derived streams and training load, or `nil` when the activity isn't on the server yet (`404`).
    public func detail(activityId: UUID) async throws(ActivityDetailUnavailable) -> ActivityServerDetail? {
        let response: Operations.getActivity.Output
        do {
            response = try await client.getActivity(path: .init(id: activityId.uuidString.lowercased()))
        } catch {
            throw ActivityDetailUnavailable()
        }
        switch response {
        case .ok(let ok):
            guard let activity = try? ok.body.json else { throw ActivityDetailUnavailable() }
            return ActivityServerDetail(
                streams: activity.streams.map(ActivityStreamPreview.init),
                trainingLoad: activity.trainingLoad.map(ActivityLoadDetail.init))
        case .notFound:
            return nil
        case .forbidden:
            throw ActivityDetailUnavailable(consentRequired: true)
        default:
            throw ActivityDetailUnavailable()
        }
    }

    /// The stream preview alone, or `nil` when the activity has no stream or isn't on the server yet (`404`).
    public func preview(activityId: UUID) async throws(ActivityDetailUnavailable) -> ActivityStreamPreview? {
        try await detail(activityId: activityId)?.streams
    }
}

extension ActivityStreamPreview {
    init(_ streams: Components.Schemas.ActivityStreams) {
        self.init(
            route: streams.routePolyline.map(Polyline.decode) ?? [],
            channels: streams.preview.additionalProperties.mapValues { Channel(time: $0.time, values: $0.values) },
            splits: streams.splits.map {
                Split(
                    index: $0.index, elapsedS: $0.elapsedS, movingS: $0.movingS, distanceM: $0.distanceM,
                    avgHeartRate: $0.avgHeartRate)
            })
    }
}

extension ActivityLoadDetail {
    init(_ load: Components.Schemas.ActivityTrainingLoad) {
        self.init(
            scale: TrainingLoadScale(apiValue: load.model),
            value: load.value,
            method: load.method,
            intensityFactor: load.intensityFactor,
            isEstimate: load.isEstimate,
            thresholds: load.thresholds.map {
                AppliedThreshold(key: $0.key, value: $0.value, isEstimate: $0.isEstimate)
            })
    }
}
