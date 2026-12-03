import EnduvaAPIClient
import Foundation

/// Reading an activity's stream preview failed: offline, signed out or an unexpected answer.
public struct ActivityDetailUnavailable: Error, Equatable, Sendable {}

/// Reads the activity detail's stream preview from `GET /v1/activities/{id}`.
public struct APIActivityDetailSource: Sendable {
    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    /// The preview, or `nil` when the activity has no stream or isn't on the server yet (not pushed, `404`).
    public func preview(activityId: UUID) async throws(ActivityDetailUnavailable) -> ActivityStreamPreview? {
        let response: Operations.getActivity.Output
        do {
            response = try await client.getActivity(path: .init(id: activityId.uuidString.lowercased()))
        } catch {
            throw ActivityDetailUnavailable()
        }
        switch response {
        case .ok(let ok):
            guard let activity = try? ok.body.json else { throw ActivityDetailUnavailable() }
            return activity.streams.map(ActivityStreamPreview.init)
        case .notFound:
            return nil
        default:
            throw ActivityDetailUnavailable()
        }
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
