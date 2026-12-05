import EnduvaAPIClient
import Foundation

/// One day of the VO2max trend (ml/kg/min): an Apple Health value, or else the server's estimate from that day's runs.
public struct Vo2maxPoint: Equatable, Sendable {
    public let date: Date
    public let value: Double
    public let isEstimate: Bool

    public init(date: Date, value: Double, isEstimate: Bool) {
        self.date = date
        self.value = value
        self.isEstimate = isEstimate
    }
}

/// Reading the VO2max trend failed: offline, signed out, no health-data consent or an unexpected answer.
public struct Vo2maxUnavailable: Error, Equatable, Sendable {}

/// Reads the VO2max trend (`GET /v1/vo2max`).
public struct APIVo2maxSource: Sendable {
    /// The trend's range in days, up to today.
    public static let days = 365

    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    /// The year up to `today`, oldest first.
    public func trend(today: Date, calendar: Calendar) async throws(Vo2maxUnavailable) -> [Vo2maxPoint] {
        let from = calendar.date(byAdding: .day, value: -(Self.days - 1), to: today) ?? today
        let query = Operations.getVo2maxTrend.Input.Query(
            from: TrainingLoadShaping.apiDay(from, calendar: calendar),
            to: TrainingLoadShaping.apiDay(today, calendar: calendar))
        do {
            guard case .ok(let response) = try await client.getVo2maxTrend(query: query) else {
                throw Vo2maxUnavailable()
            }
            return Self.points(try response.body.json, calendar: calendar)
        } catch {
            throw Vo2maxUnavailable()
        }
    }

    static func points(_ trend: Components.Schemas.Vo2maxTrend, calendar: Calendar) -> [Vo2maxPoint] {
        trend.days.compactMap { day in
            TrainingLoadShaping.day(day.date, calendar: calendar).map {
                Vo2maxPoint(date: $0, value: day.value, isEstimate: day.source == .estimate)
            }
        }
        .sorted { $0.date < $1.date }
    }
}
