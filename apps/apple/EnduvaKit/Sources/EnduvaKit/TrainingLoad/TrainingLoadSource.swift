import EnduvaAPIClient
import Foundation

/// Reading the training load failed: offline, signed out or an unexpected answer.
public struct TrainingLoadUnavailable: Error, Equatable, Sendable {}

/// Reads the training-load series (`GET /v1/training-load`) and the thresholds (`GET /v1/me/thresholds`).
public struct APITrainingLoadSource: Sendable {
    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    /// The year up to `today` (the longest range) and the methods' threshold status.
    public func snapshot(today: Date, calendar: Calendar) async throws(TrainingLoadUnavailable)
        -> TrainingLoadSnapshot
    {
        let from = TrainingLoadRange.oneYear.start(endingOn: today, calendar: calendar)
        let query = Operations.getTrainingLoad.Input.Query(
            from: TrainingLoadShaping.apiDay(from, calendar: calendar),
            to: TrainingLoadShaping.apiDay(today, calendar: calendar))
        do {
            async let seriesResponse = client.getTrainingLoad(query: query)
            async let thresholdsResponse = client.getThresholds()
            guard case .ok(let series) = try await seriesResponse,
                case .ok(let thresholds) = try await thresholdsResponse
            else { throw TrainingLoadUnavailable() }
            return Self.snapshot(try series.body.json, try thresholds.body.json, calendar: calendar)
        } catch {
            throw TrainingLoadUnavailable()
        }
    }

    static func snapshot(
        _ series: Components.Schemas.TrainingLoad, _ thresholds: Components.Schemas.Thresholds, calendar: Calendar
    ) -> TrainingLoadSnapshot {
        let days = series.days.compactMap { day in
            TrainingLoadShaping.day(day.date, calendar: calendar).map {
                TrainingLoadDay(date: $0, load: day.load, ctl: day.ctl, atl: day.atl, tsb: day.tsb)
            }
        }
        let values = thresholds.values
        return TrainingLoadSnapshot(
            days: days, pending: series.pending,
            methods: TrainingLoadShaping.methods(
                values: ["lthr": values.lthr, "thresholdSpeedMps": values.thresholdSpeedMps, "cssMps": values.cssMps]
                    .compactMapValues { $0 },
                estimated: Set(thresholds.estimated.map(\.rawValue))))
    }
}
