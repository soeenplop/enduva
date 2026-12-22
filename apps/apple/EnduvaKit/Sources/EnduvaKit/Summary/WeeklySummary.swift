import EnduvaAPIClient
import Foundation

/// The weekly summary of training and nutrition (task 4.7), as `GET /v1/summaries/weekly` answers it.
public typealias WeeklySummaryReport = Components.Schemas.WeeklySummary

/// What stood out in a week; the server may add codes, which the app leaves out until it knows them.
public enum WeeklySummaryHighlight: String, CaseIterable, Sendable {
    case planComplete = "plan_complete"
    case planMissed = "plan_missed"
    case noTraining = "no_training"
    case highRpe = "high_rpe"
    case kcalOnTarget = "kcal_on_target"
    case kcalAboveTarget = "kcal_above_target"
    case kcalBelowTarget = "kcal_below_target"
    case proteinLow = "protein_low"
    case fewDaysLogged = "few_days_logged"
    case noNutrition = "no_nutrition"

    /// The known highlights among `codes`, in their order.
    public static func known(_ codes: [String]) -> [WeeklySummaryHighlight] {
        codes.compactMap(WeeklySummaryHighlight.init(rawValue:))
    }
}

/// Reading the summary failed: offline, signed out or an unexpected answer, or (`consentRequired`) the server hides it
/// because the user has no active `health_data` consent (`403`).
public struct WeeklySummaryUnavailable: Error, Equatable, Sendable {
    public let consentRequired: Bool

    public init(consentRequired: Bool = false) {
        self.consentRequired = consentRequired
    }
}

/// Reads the weekly summary (`GET /v1/summaries/weekly`).
public struct APIWeeklySummarySource: Sendable {
    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    /// The summary of the week holding `week` (`yyyy-MM-dd`), or of the last complete week without one.
    public func summary(week: String?) async throws(WeeklySummaryUnavailable) -> WeeklySummaryReport {
        do {
            let output = try await client.getWeeklySummary(query: .init(week: week))
            if case .forbidden = output { throw WeeklySummaryUnavailable(consentRequired: true) }
            guard case .ok(let response) = output else { throw WeeklySummaryUnavailable() }
            return try response.body.json
        } catch let error as WeeklySummaryUnavailable {
            throw error
        } catch {
            throw WeeklySummaryUnavailable()
        }
    }

    /// The `yyyy-MM-dd` day `weeks` weeks from `weekStart`, to ask for a neighbouring week; nil for an invalid day.
    public static func neighbourWeek(_ weekStart: String, weeks: Int) -> String? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        guard let start = TrainingLoadShaping.day(weekStart, calendar: calendar),
            let target = calendar.date(byAdding: .day, value: 7 * weeks, to: start)
        else { return nil }
        return TrainingLoadShaping.apiDay(target, calendar: calendar)
    }

    /// The day to ask for the week after the one starting on `weekStart`; nil from the running week (`complete` is
    /// false) on, since later weeks hold no records yet.
    public static func nextWeek(_ weekStart: String, complete: Bool) -> String? {
        complete ? neighbourWeek(weekStart, weeks: 1) : nil
    }
}
