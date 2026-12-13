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

    /// A value as typed into a field: no grouping, up to two decimals (or 1–2 significant digits for positive
    /// values below 0.01 so counts like `1/200` don't display as `"0"`).
    static func input(_ value: Double, locale: Locale = .current) -> String {
        if value > 0 && value < 0.01 {
            return value.formatted(.number.grouping(.never).precision(.significantDigits(1...2)).locale(locale))
        }
        return value.formatted(.number.grouping(.never).precision(.fractionLength(0...2)).locale(locale))
    }

    /// Serving count with up to two decimals (e.g. "0.25", "0.5", "1", "2"), or 1–2 significant digits for positive
    /// counts below 0.01 so tiny counts like `1/200` never render as `"0"`.
    static func servingCount(_ value: Double, locale: Locale = .current) -> String {
        if value > 0 && value < 0.01 {
            return value.formatted(.number.precision(.significantDigits(1...2)).locale(locale))
        }
        return value.formatted(.number.precision(.fractionLength(0...2)).locale(locale))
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

/// Tracks programmatic text updates so formatting a high-precision value (e.g. `1/3` -> `"0.33"`) for display never
/// feeds the rounded string back into the bound `Double?`.
struct NumberFieldSync {
    private(set) var text = ""
    private var syncedText: String?

    mutating func sync(from value: Double?, locale: Locale = .current) {
        let formatted = value.map { NutritionFormat.input($0, locale: locale) } ?? ""
        syncedText = formatted
        text = formatted
    }

    mutating func syncIfNeeded(from value: Double?, locale: Locale = .current) {
        if NumberField.parse(text, locale: locale) != value {
            sync(from: value, locale: locale)
        }
    }

    /// Returns `.some(parsed)` for a user edit, or `nil` when `newText` merely echoes the last programmatic sync.
    mutating func handleTextChange(_ newText: String, locale: Locale = .current) -> Double?? {
        text = newText
        if newText == syncedText { return nil }
        syncedText = nil
        return .some(NumberField.parse(newText, locale: locale))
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
    /// A label shown as is instead of `title`, e.g. a food's name.
    var verbatim: String?

    @State private var field = NumberFieldSync()

    private var textBinding: Binding<String> {
        Binding(
            get: { field.text },
            set: { new in
                if let updated = field.handleTextChange(new) { value = updated }
            })
    }

    var body: some View {
        LabeledContent {
            HStack(spacing: 4) {
                Group {
                    if let verbatim {
                        TextField(verbatim, text: textBinding)
                    } else {
                        TextField(title, text: textBinding)
                    }
                }
                .keyboardType(keyboard)
                .multilineTextAlignment(.trailing)
                .accessibilityIdentifier(identifier ?? "")
                if let unit { Text(verbatim: unit).foregroundStyle(Palette.muted) }
            }
        } label: {
            if let verbatim { Text(verbatim: verbatim) } else { Text(title) }
        }
        .onAppear { field.sync(from: value) }
        .onChange(of: value) { _, new in field.syncIfNeeded(from: new) }
    }

    static func parse(_ text: String, locale: Locale = .current) -> Double? {
        if let quantity = DiaryMath.parseQuantity(text, locale: locale) { return quantity }
        guard let decimal = DiaryMath.parseDecimal(text, locale: locale), decimal == 0 else { return nil }
        return 0
    }
}
