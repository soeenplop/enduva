import EnduvaAPIClient
import Foundation

/// One user-set threshold override starting on `validFrom` (`YYYY-MM-DD`).
public struct ThresholdOverrideItem: Equatable, Sendable, Identifiable {
    public var validFrom: String
    public var hrMax: Double?
    public var hrRest: Double?
    public var lthr: Double?
    public var thresholdSpeedMps: Double?
    public var cssMps: Double?
    public var hrZoneBoundaries: [Double]?
    public var id: String { validFrom }

    public init(
        validFrom: String, hrMax: Double? = nil, hrRest: Double? = nil, lthr: Double? = nil,
        thresholdSpeedMps: Double? = nil, cssMps: Double? = nil, hrZoneBoundaries: [Double]? = nil
    ) {
        self.validFrom = validFrom
        self.hrMax = hrMax
        self.hrRest = hrRest
        self.lthr = lthr
        self.thresholdSpeedMps = thresholdSpeedMps
        self.cssMps = cssMps
        self.hrZoneBoundaries = hrZoneBoundaries
    }
}

/// Active thresholds and heart-rate zones on `date`, which keys are auto-estimated, and the user's dated overrides.
public struct ThresholdsSnapshot: Equatable, Sendable {
    public var date: String
    public var hrMax: Double?
    public var hrRest: Double?
    public var lthr: Double?
    public var thresholdSpeedMps: Double?
    public var cssMps: Double?
    public var hrZoneBoundaries: [Double]?
    public var estimated: Set<String>
    public var overrides: [ThresholdOverrideItem]

    public init(
        date: String, hrMax: Double? = nil, hrRest: Double? = nil, lthr: Double? = nil,
        thresholdSpeedMps: Double? = nil, cssMps: Double? = nil, hrZoneBoundaries: [Double]? = nil,
        estimated: Set<String> = [], overrides: [ThresholdOverrideItem] = []
    ) {
        self.date = date
        self.hrMax = hrMax
        self.hrRest = hrRest
        self.lthr = lthr
        self.thresholdSpeedMps = thresholdSpeedMps
        self.cssMps = cssMps
        self.hrZoneBoundaries = hrZoneBoundaries
        self.estimated = estimated
        self.overrides = overrides
    }

    public var hasManualZones: Bool {
        overrides.contains { $0.validFrom <= date && $0.hrZoneBoundaries != nil }
    }

    /// Derived 5-zone bpm boundaries (`[0.6, 0.7, 0.8, 0.9]` of Karvonen HRR or `% HRmax`) when custom ones aren't set.
    public var derivedZoneBoundaries: [Int]? {
        ThresholdsFormat.derivedZoneBoundaries(hrMax: hrMax, hrRest: hrRest)
    }
}

/// Raw text inputs of the threshold and heart-rate zone form on iOS.
public struct ThresholdOverrideDraft: Equatable, Sendable {
    public var validFrom: String
    public var hrMax: String
    public var hrRest: String
    public var lthr: String
    public var thresholdPace: String
    public var cssPace: String
    public var zones: [String]

    public init(
        validFrom: String, hrMax: String = "", hrRest: String = "", lthr: String = "",
        thresholdPace: String = "", cssPace: String = "", zones: [String] = ["", "", "", ""]
    ) {
        self.validFrom = validFrom
        self.hrMax = hrMax
        self.hrRest = hrRest
        self.lthr = lthr
        self.thresholdPace = thresholdPace
        self.cssPace = cssPace
        self.zones = zones.count == 4 ? zones : ["", "", "", ""]
    }

    public init(item: ThresholdOverrideItem) {
        self.init(
            validFrom: item.validFrom,
            hrMax: item.hrMax.map { "\(Int($0.rounded()))" } ?? "",
            hrRest: item.hrRest.map { "\(Int($0.rounded()))" } ?? "",
            lthr: item.lthr.map { "\(Int($0.rounded()))" } ?? "",
            thresholdPace: item.thresholdSpeedMps.map { ThresholdsFormat.speedToClock(mps: $0, unitM: 1000) } ?? "",
            cssPace: item.cssMps.map { ThresholdsFormat.speedToClock(mps: $0, unitM: 100) } ?? "",
            zones: (0..<4).map { idx in
                guard let bounds = item.hrZoneBoundaries, idx < bounds.count else { return "" }
                return "\(Int(bounds[idx].rounded()))"
            })
    }
}

public enum ThresholdsFormat {
    private static let defaultFractions = [0.6, 0.7, 0.8, 0.9]

    /// Converts a speed in m/s into `m:ss` per `unitM` metres (`1000` for running, `100` for swimming).
    public static func speedToClock(mps: Double, unitM: Double) -> String {
        guard mps.isFinite, mps > 0 else { return "" }
        let total = Int((unitM / mps).rounded())
        return String(format: "%d:%02d", total / 60, total % 60)
    }

    /// Parses `m:ss` or `mm:ss` per `unitM` metres into a speed in m/s; `nil` when malformed.
    public static func clockToSpeed(_ text: String, unitM: Double) -> Double? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = trimmed.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 2, parts[0].count <= 2, parts[1].count == 2,
            let minutes = Int(parts[0]), let seconds = Int(parts[1]),
            minutes >= 0, (0..<60).contains(seconds)
        else { return nil }
        let total = minutes * 60 + seconds
        guard total > 0 else { return nil }
        return unitM / Double(total)
    }

    /// Formats a threshold value by API key (`bpm`, `/km` or `/100 m`).
    public static func formatValue(key: String, value: Double) -> String {
        switch key {
        case "thresholdSpeedMps": "\(speedToClock(mps: value, unitM: 1000)) /km"
        case "cssMps": "\(speedToClock(mps: value, unitM: 100)) /100 m"
        default: "\(Int(value.rounded())) bpm"
        }
    }

    /// Derived 5-zone bpm boundaries (`hr_reserve` when `0 < hrRest < hrMax`, else `max_hr`).
    public static func derivedZoneBoundaries(hrMax: Double?, hrRest: Double?) -> [Int]? {
        guard let hrMax, hrMax.isFinite, hrMax > 0 else { return nil }
        if let hrRest, hrRest.isFinite, hrRest > 0, hrRest < hrMax {
            return defaultFractions.map { Int((hrRest + $0 * (hrMax - hrRest)).rounded()) }
        }
        return defaultFractions.map { Int(($0 * hrMax).rounded()) }
    }

    /// Validates `draft` against the API's range and ascending-zones rules; `nil` when invalid or empty.
    public static func parseDraft(_ draft: ThresholdOverrideDraft) -> (
        validFrom: String, update: Components.Schemas.ThresholdOverrideUpdate
    )? {
        let day = draft.validFrom.trimmingCharacters(in: .whitespacesAndNewlines)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        guard day.count == 10, TrainingLoadShaping.day(day, calendar: calendar) != nil else { return nil }

        guard let hrMax = parseOptionalNumber(draft.hrMax, range: 60...250),
            let hrRest = parseOptionalNumber(draft.hrRest, range: 20...150),
            let lthr = parseOptionalNumber(draft.lthr, range: 60...250),
            let speed = parseOptionalSpeed(draft.thresholdPace, unitM: 1000, range: 0.5...10),
            let css = parseOptionalSpeed(draft.cssPace, unitM: 100, range: 0.2...3),
            let zones = parseZoneBoundaries(draft.zones)
        else { return nil }

        guard hrMax != nil || hrRest != nil || lthr != nil || speed != nil || css != nil || zones != nil else {
            return nil
        }
        return (
            validFrom: day,
            update: .init(
                hrMax: hrMax, hrRest: hrRest, lthr: lthr,
                thresholdSpeedMps: speed, cssMps: css, hrZoneBoundaries: zones)
        )
    }

    /// Double-optional: outer `nil` means invalid input, inner `nil` means left blank.
    private static func parseOptionalNumber(_ text: String, range: ClosedRange<Double>) -> Double?? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return .some(nil) }
        guard let value = Double(trimmed.replacingOccurrences(of: ",", with: ".")),
            value.isFinite, range.contains(value)
        else { return nil }
        return .some(value)
    }

    private static func parseOptionalSpeed(
        _ text: String, unitM: Double, range: ClosedRange<Double>
    ) -> Double?? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return .some(nil) }
        guard let speed = clockToSpeed(trimmed, unitM: unitM), range.contains(speed) else { return nil }
        return .some(speed)
    }

    private static func parseZoneBoundaries(_ texts: [String]) -> [Double]?? {
        guard texts.count == 4 else { return nil }
        var parsed: [Double] = []
        var emptyCount = 0
        for item in texts {
            let trimmed = item.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty {
                emptyCount += 1
            } else if let val = Double(trimmed.replacingOccurrences(of: ",", with: ".")),
                val.isFinite, (30...250).contains(val)
            {
                parsed.append(val)
            } else {
                return nil
            }
        }
        if emptyCount == 4 { return .some(nil) }
        guard parsed.count == 4, parsed[0] < parsed[1], parsed[1] < parsed[2], parsed[2] < parsed[3] else {
            return nil
        }
        return .some(parsed)
    }
}

public enum ThresholdsOutcome: Equatable, Sendable {
    case ok(ThresholdsSnapshot)
    case deleted
    case invalid
    case consentRequired
    case signedOut
    case unavailable
}

/// Reads and updates thresholds and custom heart-rate zones (`GET/PUT/DELETE /v1/me/thresholds`).
public struct APIThresholdsSource: Sendable {
    private let client: Client

    public init(client: Client) {
        self.client = client
    }

    public func load() async -> ThresholdsOutcome {
        guard let output = try? await client.getThresholds(.init()) else { return .unavailable }
        switch output {
        case .ok(let ok):
            guard let json = try? ok.body.json else { return .unavailable }
            return .ok(Self.map(json))
        case .forbidden: return .consentRequired
        case .unauthorized: return .signedOut
        default: return .unavailable
        }
    }

    public func save(validFrom: String, update: Components.Schemas.ThresholdOverrideUpdate) async -> ThresholdsOutcome {
        guard
            let output = try? await client.putThresholdOverride(
                .init(path: .init(validFrom: validFrom), body: .json(update)))
        else { return .unavailable }
        switch output {
        case .ok(let ok):
            guard let json = try? ok.body.json else { return .unavailable }
            return .ok(Self.map(json))
        case .badRequest: return .invalid
        case .forbidden: return .consentRequired
        case .unauthorized: return .signedOut
        default: return .unavailable
        }
    }

    public func delete(validFrom: String) async -> ThresholdsOutcome {
        guard let output = try? await client.deleteThresholdOverride(.init(path: .init(validFrom: validFrom)))
        else { return .unavailable }
        switch output {
        case .noContent: return .deleted
        case .unauthorized: return .signedOut
        default: return .unavailable
        }
    }

    static func map(_ dto: Components.Schemas.Thresholds) -> ThresholdsSnapshot {
        let vals = dto.values
        let overrides = dto.overrides.map {
            ThresholdOverrideItem(
                validFrom: $0.validFrom, hrMax: $0.hrMax, hrRest: $0.hrRest, lthr: $0.lthr,
                thresholdSpeedMps: $0.thresholdSpeedMps, cssMps: $0.cssMps,
                hrZoneBoundaries: $0.hrZoneBoundaries)
        }
        return ThresholdsSnapshot(
            date: dto.date, hrMax: vals.hrMax, hrRest: vals.hrRest, lthr: vals.lthr,
            thresholdSpeedMps: vals.thresholdSpeedMps, cssMps: vals.cssMps,
            hrZoneBoundaries: vals.hrZoneBoundaries,
            estimated: Set(dto.estimated.map(\.rawValue)),
            overrides: overrides)
    }
}
