import EnduvaAPIClient
import Foundation

/// Reading the training load failed: offline, signed out or an unexpected answer, or (`consentRequired`) the server
/// hides it because the user has no active `health_data` consent (`403`).
public struct TrainingLoadUnavailable: Error, Equatable, Sendable {
    public let consentRequired: Bool

    public init(consentRequired: Bool = false) {
        self.consentRequired = consentRequired
    }
}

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
            let (seriesOutput, thresholdsOutput) = try await (seriesResponse, thresholdsResponse)
            if case .forbidden = seriesOutput { throw TrainingLoadUnavailable(consentRequired: true) }
            if case .forbidden = thresholdsOutput { throw TrainingLoadUnavailable(consentRequired: true) }
            guard case .ok(let series) = seriesOutput, case .ok(let thresholds) = thresholdsOutput
            else { throw TrainingLoadUnavailable() }
            return Self.snapshot(try series.body.json, try thresholds.body.json, calendar: calendar)
        } catch let error as TrainingLoadUnavailable {
            throw error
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
        let scale = TrainingLoadScale(apiValue: series.model)
        let bands = TrainingLoadFormBands(fresh: series.formBands.fresh, fatigued: series.formBands.fatigued)
        var snapshot = TrainingLoadSnapshot(
            days: days, pending: series.pending,
            methods: TrainingLoadShaping.methods(
                values: [
                    "hrMax": values.hrMax, "hrRest": values.hrRest, "lthr": values.lthr,
                    "thresholdSpeedMps": values.thresholdSpeedMps, "cssMps": values.cssMps,
                ].compactMapValues { $0 },
                estimated: Set(thresholds.estimated.map(\.rawValue)),
                scale: scale),
            scale: scale,
            formBands: bands)
        for day in series.plannedLoads ?? [] {
            guard let date = TrainingLoadShaping.day(day.date, calendar: calendar) else { continue }
            snapshot.plannedLoads[date] = day.load
            if day.incomplete { snapshot.incompletePlan = true }
        }
        return snapshot
    }
}
