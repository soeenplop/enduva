import EnduvaKit
import Foundation
import SwiftUI

/// Body height and weight as the screens show them: in the unit they were given (cm, kg), never converted to the
/// locale's preferred unit or rounded to metres.
enum BodyFormat {
    /// A height in centimetres, e.g. "182 cm".
    static func height(cm: Double, locale: Locale = .autoupdatingCurrent) -> String {
        Measurement(value: cm, unit: UnitLength.centimeters).formatted(style(locale))
    }

    /// A weight in kilograms with up to one decimal, e.g. "72.5 kg".
    static func weight(kg: Double, locale: Locale = .autoupdatingCurrent) -> String {
        Measurement(value: kg, unit: UnitMass.kilograms).formatted(style(locale))
    }

    /// The day a weight was measured, in its own time zone, e.g. "Dec 8, 2026".
    static func measuredOn(_ metric: BodyMetricData, locale: Locale = .autoupdatingCurrent) -> String {
        var style = Date.FormatStyle(date: .abbreviated, time: .omitted).locale(locale)
        style.timeZone = TimeZone(identifier: metric.timeZone) ?? .autoupdatingCurrent
        return metric.measuredAt.formatted(style)
    }

    static func source(_ source: BodyMetricSource) -> LocalizedStringResource {
        switch source {
        case .manual: "profile.weight.source.manual"
        case .healthkit: "profile.weight.source.healthkit"
        }
    }

    private static func style<UnitType: Dimension>(_ locale: Locale) -> Measurement<UnitType>.FormatStyle {
        .measurement(
            width: .abbreviated, usage: .asProvided, numberFormatStyle: .number.precision(.fractionLength(0...1))
        )
        .locale(locale)
    }
}
