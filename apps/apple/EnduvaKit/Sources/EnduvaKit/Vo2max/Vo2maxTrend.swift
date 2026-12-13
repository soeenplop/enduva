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

/// Reading the VO2max trend failed: offline, signed out or an unexpected answer, or (`consentRequired`) the server hides
/// it because the user has no active `health_data` consent (`403`).
public struct Vo2maxUnavailable: Error, Equatable, Sendable {
    public let consentRequired: Bool

    public init(consentRequired: Bool = false) {
        self.consentRequired = consentRequired
    }
}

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
            let output = try await client.getVo2maxTrend(query: query)
            if case .forbidden = output { throw Vo2maxUnavailable(consentRequired: true) }
            guard case .ok(let response) = output else { throw Vo2maxUnavailable() }
            return Self.points(try response.body.json, calendar: calendar)
        } catch let error as Vo2maxUnavailable {
            throw error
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
