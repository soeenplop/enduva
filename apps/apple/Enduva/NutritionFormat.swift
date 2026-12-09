import EnduvaKit
import SwiftUI

/// The diary's names and numbers as the screens show them.
enum NutritionFormat {
    static let meals: [DiaryMeal] = [.breakfast, .lunch, .dinner, .snack]

    static func meal(_ meal: DiaryMeal) -> LocalizedStringKey {
        switch meal {
        case .breakfast: "nutrition.meal.breakfast"
        case .lunch: "nutrition.meal.lunch"
        case .dinner: "nutrition.meal.dinner"
        case .snack: "nutrition.meal.snack"
        }
    }

    static func serving(_ unit: ServingUnit) -> LocalizedStringKey {
        switch unit {
        case .piece: "nutrition.serving.piece"
        case .slice: "nutrition.serving.slice"
        case .portion: "nutrition.serving.portion"
        case .cup: "nutrition.serving.cup"
        case .glass: "nutrition.serving.glass"
        case .tablespoon: "nutrition.serving.tablespoon"
        case .teaspoon: "nutrition.serving.teaspoon"
        case .handful: "nutrition.serving.handful"
        case .package: "nutrition.serving.package"
        }
    }

    /// Whole kilocalories, e.g. "1,250".
    static func kcal(_ value: Double?) -> String { (value ?? 0).formatted(.number.precision(.fractionLength(0))) }

    /// Grams or millilitres with up to one decimal, e.g. "12.5".
    static func amount(_ value: Double?) -> String { (value ?? 0).formatted(.number.precision(.fractionLength(0...1))) }

    /// A value as typed into a field: no grouping, up to two decimals.
    static func input(_ value: Double) -> String {
        value.formatted(.number.grouping(.never).precision(.fractionLength(0...2)))
    }

    /// Serving count with up to two decimals, e.g. "0.25", "0.5", "1", "2".
    static func servingCount(_ value: Double, locale: Locale = .current) -> String {
        value.formatted(.number.precision(.fractionLength(0...2)).locale(locale))
    }

    static func unit(_ basis: AmountUnit) -> String { basis == .ml ? "ml" : "g" }

    /// How an entry was logged, e.g. "2 × Slice · 80 g" or "0.25 × Package · 125 g", or nil for a quick-add.
    static func portion(_ entry: DiaryEntryData, locale: Locale = .current) -> String? {
        guard let amount = entry.amount else { return nil }
        let formattedAmount = amount.formatted(.number.precision(.fractionLength(0...1)).locale(locale))
        let base = "\(formattedAmount) \(entry.amountUnit == .ml ? "ml" : "g")"
        guard let raw = entry.servingUnit?.rawValue, let unit = ServingUnit(rawValue: raw),
            let count = entry.servingCount
        else { return base }
        var resource = servingResource(unit)
        resource.locale = locale
        return "\(servingCount(count, locale: locale)) × \(String(localized: resource)) · \(base)"
    }

    static func servingResource(_ unit: ServingUnit) -> LocalizedStringResource {
        switch unit {
        case .piece: "nutrition.serving.piece"
        case .slice: "nutrition.serving.slice"
        case .portion: "nutrition.serving.portion"
        case .cup: "nutrition.serving.cup"
        case .glass: "nutrition.serving.glass"
        case .tablespoon: "nutrition.serving.tablespoon"
        case .teaspoon: "nutrition.serving.teaspoon"
        case .handful: "nutrition.serving.handful"
        case .package: "nutrition.serving.package"
        }
    }

    /// The day as a heading, e.g. "Tuesday, 8 December".
    static func day(_ day: String) -> String {
        guard let date = DiaryMath.date(day) else { return day }
        var style = Date.FormatStyle.dateTime.weekday(.wide).day().month(.wide)
        style.timeZone = .gmt
        return date.formatted(style)
    }
}

/// A number field for an optional value, e.g. grams of protein. The value follows every keystroke (a formatted
/// `TextField` only commits on submit, so a toolbar button would save the old value); empty or unreadable is nil.
struct NumberField: View {
    let title: LocalizedStringKey
    @Binding var value: Double?
    var unit: String?
    var identifier: String?
    var keyboard: UIKeyboardType = .decimalPad

    @State private var text = ""

    var body: some View {
        LabeledContent {
            HStack(spacing: 4) {
                TextField(title, text: $text)
                    .keyboardType(keyboard)
                    .multilineTextAlignment(.trailing)
                    .accessibilityIdentifier(identifier ?? "")
                    .onChange(of: text) { _, new in value = Self.parse(new) }
                if let unit { Text(verbatim: unit).foregroundStyle(Palette.muted) }
            }
        } label: {
            Text(title)
        }
        .onAppear { text = value.map(NutritionFormat.input) ?? "" }
        .onChange(of: value) { _, new in
            // Set from outside (e.g. a form filled from an entry): show it unless the text already says so.
            if Self.parse(text) != new { text = new.map(NutritionFormat.input) ?? "" }
        }
    }

    static func parse(_ text: String, locale: Locale = .current) -> Double? {
        if let quantity = DiaryMath.parseQuantity(text, locale: locale) { return quantity }
        guard let decimal = DiaryMath.parseDecimal(text, locale: locale), decimal == 0 else { return nil }
        return 0
    }
}
