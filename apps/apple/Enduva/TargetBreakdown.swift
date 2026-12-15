import EnduvaKit
import SwiftUI

/// One line of the daily kcal target's breakdown (#654): a value, a change (shown signed) or a sum.
struct TargetBreakdownRow: Identifiable {
    enum Kind { case value, change, sum }

    let id: String
    let label: LocalizedStringResource
    var detail: LocalizedStringResource?
    let kcal: Int
    let kind: Kind

    /// How the target is computed, from the API's breakdown so web and iPhone show the same numbers: BMR (or resting
    /// energy), activity, daily expenditure, weight goal, the floor and medication when they changed the target, and
    /// the target. The changes add up to the sums. `share` is the measured active energy's credit share, if any.
    static func rows(_ target: DailyNutritionTarget, share: Double?, locale: Locale = .current) -> [Self] {
        let format = Format(locale: locale)
        let (bmr, activity, goal, floor) = (
            target.breakdown.bmr, target.breakdown.activity, target.breakdown.goal, target.breakdown.floor
        )
        var rows = [
            Self(
                id: "bmr", label: "nutrition.breakdown.bmr", detail: bmrDetail(bmr, format), kcal: target.bmrKcal,
                kind: .value)
        ]
        if activity.basis == .resting {
            rows.append(
                Self(
                    id: "resting", label: "nutrition.breakdown.resting",
                    detail: "nutrition.breakdown.resting.detail", kcal: activity.basisKcal, kind: .value))
        }
        rows += [
            Self(
                id: "activity", label: "nutrition.breakdown.activity",
                detail: activityDetail(activity, share: share, format), kcal: activity.addedKcal, kind: .change),
            Self(id: "tdee", label: "nutrition.breakdown.tdee", kcal: target.tdeeKcal, kind: .sum),
            Self(
                id: "goal", label: "nutrition.breakdown.goal", detail: goalDetail(goal, format), kcal: goal.kcal,
                kind: .change),
        ]
        if floor.addedKcal != 0 {
            rows.append(
                Self(
                    id: "floor", label: "nutrition.breakdown.floor",
                    detail: "nutrition.breakdown.floor.detail \(format.number(Double(floor.kcal), 0))",
                    kcal: floor.addedKcal, kind: .change))
        }
        if target.medicationKcal != 0 {
            rows.append(
                Self(
                    id: "medication", label: "nutrition.breakdown.medication", kcal: target.medicationKcal,
                    kind: .change))
        }
        rows.append(Self(id: "total", label: "nutrition.breakdown.total", kcal: target.totalKcal, kind: .sum))
        return rows
    }

    /// Numbers and nested strings in the rows' locale.
    private struct Format {
        let locale: Locale

        func number(_ value: Double, _ digits: Int = 1) -> String {
            value.formatted(.number.precision(.fractionLength(0...digits)).locale(locale))
        }

        func text(_ resource: LocalizedStringResource) -> String {
            var resource = resource
            resource.locale = locale
            return String(localized: resource)
        }
    }

    private static func bmrDetail(_ bmr: NutritionTargetBreakdown.bmrPayload, _ format: Format)
        -> LocalizedStringResource
    {
        let weight = format.number(bmr.weightKg)
        if bmr.formula == .katch_mcardle {
            return "nutrition.breakdown.bmr.katch \(weight) \(format.number(bmr.bodyFatPercent ?? 0))"
        }
        let sex: LocalizedStringResource =
            switch bmr.sex {
            case .male: "nutrition.breakdown.sex.male"
            case .female: "nutrition.breakdown.sex.female"
            default: "nutrition.breakdown.sex.unknown"
            }
        let height = format.number(bmr.heightCm)
        return "nutrition.breakdown.bmr.mifflin \(weight) \(height) \(String(bmr.ageYears)) \(format.text(sex))"
    }

    private static func activityDetail(
        _ activity: NutritionTargetBreakdown.activityPayload, share: Double?, _ format: Format
    ) -> LocalizedStringResource {
        guard let factor = activity.factor else {
            let percent = (share ?? 0).formatted(.percent.precision(.fractionLength(0)).locale(format.locale))
            return "nutrition.breakdown.activity.measured \(percent)"
        }
        let factorText = format.number(factor, 3)
        guard let level = activity.level, level != ._empty else {
            return "nutrition.breakdown.activity.fallback \(factorText)"
        }
        return "nutrition.breakdown.activity.level \(format.text(levelName(level))) \(factorText)"
    }

    private static func goalDetail(_ goal: NutritionTargetBreakdown.goalPayload, _ format: Format)
        -> LocalizedStringResource
    {
        let pace = format.number(goal.paceKgPerWeek, 2)
        return switch goal.goal {
        case .lose: "nutrition.breakdown.goal.lose \(pace)"
        case .gain: "nutrition.breakdown.goal.gain \(pace)"
        case .maintain: "nutrition.breakdown.goal.maintain"
        }
    }

    private static func levelName(
        _ level: NutritionTargetBreakdown.activityPayload.levelPayload
    ) -> LocalizedStringResource {
        switch level {
        case .sedentary: "nutrition.breakdown.level.sedentary"
        case .light: "nutrition.breakdown.level.light"
        case .moderate: "nutrition.breakdown.level.moderate"
        case .active: "nutrition.breakdown.level.active"
        case .very_active, ._empty: "nutrition.breakdown.level.veryActive"
        }
    }
}

/// The sheet the diary's target opens: the target's breakdown and how far to trust it.
struct TargetBreakdownView: View {
    let target: DailyNutritionTarget
    let share: Double?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(TargetBreakdownRow.rows(target, share: share)) { row in
                        HStack(alignment: .firstTextBaseline) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(row.label).fontWeight(row.kind == .sum ? .semibold : .regular)
                                if let detail = row.detail {
                                    Text(detail).font(.footnote).foregroundStyle(Palette.muted)
                                }
                            }
                            Spacer()
                            Text(verbatim: kcal(row)).monospacedDigit()
                                .fontWeight(row.kind == .sum ? .semibold : .regular)
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("nutrition.breakdown.\(row.id)")
                    }
                } footer: {
                    Text("nutrition.breakdown.note")
                }
            }
            .navigationTitle(Text("nutrition.breakdown.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("nutrition.breakdown.done") { dismiss() }
                }
            }
        }
    }

    private func kcal(_ row: TargetBreakdownRow) -> String {
        let style = IntegerFormatStyle<Int>.number.sign(
            strategy: row.kind == .change ? .always(includingZero: false) : .automatic)
        return "\(row.kcal.formatted(style)) kcal"
    }
}
