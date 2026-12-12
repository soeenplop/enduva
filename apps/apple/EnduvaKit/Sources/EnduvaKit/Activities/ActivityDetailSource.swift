import EnduvaAPIClient
import Foundation

/// Reading an activity's stream preview failed: offline, signed out or an unexpected answer, or (`consentRequired`) the
/// server hides the activity because the user has no active `health_data` consent (`403`).
public struct ActivityDetailUnavailable: Error, Equatable, Sendable {
    public let consentRequired: Bool

    public init(consentRequired: Bool = false) {
        self.consentRequired = consentRequired
    }
}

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
        case .forbidden:
            throw ActivityDetailUnavailable(consentRequired: true)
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
