import EnduvaKit
import SwiftUI

/// The amount and its unit: the food's base unit (g or ml) or one of its servings.
struct PortionPicker: View {
    let food: LoggableFood
    @Binding var unit: ServingUnit?
    @Binding var amount: Double?

    var body: some View {
        NumberField(
            title: "nutrition.amount", value: $amount, identifier: "nutrition.amount",
            keyboard: unit == nil ? .decimalPad : .numbersAndPunctuation)
        WholePackageButton(food: food, unit: $unit, amount: $amount)
        if let unit {
            HStack(spacing: 8) {
                ForEach(Portion.quickCounts) { preset in
                    quickPickButton(preset, unit: unit)
                }
            }
            .frame(maxWidth: .infinity)
        }
        if !food.servings.isEmpty {
            Picker("nutrition.unit", selection: $unit) {
                Text(verbatim: NutritionFormat.unit(food.basis)).tag(ServingUnit?.none)
                ForEach(food.servings, id: \.unit) { serving in
                    Text(
                        verbatim:
                            "\(String(localized: NutritionFormat.servingResource(serving.unit))) (\(NutritionFormat.amount(serving.grams)) \(NutritionFormat.unit(food.basis)))"
                    )
                    .tag(ServingUnit?.some(serving.unit))
                }
            }
            .accessibilityIdentifier("nutrition.unit")
            .onChange(of: unit) { old, new in
                if (old == nil) != (new == nil) {
                    amount = new == nil ? 100 : 1
                }
            }
        } else {
            LabeledContent("nutrition.unit") { Text(verbatim: NutritionFormat.unit(food.basis)) }
        }
    }

    @ViewBuilder
    private func quickPickButton(_ preset: Portion.QuickCount, unit: ServingUnit) -> some View {
        let selected = amount.map { abs($0 - preset.value) < 0.001 } ?? false
        let unitName = String(localized: NutritionFormat.servingResource(unit))
        let button = Button {
            amount = preset.value
        } label: {
            Text(verbatim: preset.label)
                .font(.subheadline.weight(.medium))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .frame(maxWidth: .infinity, minHeight: 30)
        }
        .accessibilityLabel(Text("nutrition.quickPick.label \(preset.label) \(unitName)"))
        .accessibilityIdentifier("nutrition.quickPick.\(preset.id)")
        .accessibilityAddTraits(selected ? .isSelected : [])

        if selected {
            button.buttonStyle(.borderedProminent)
        } else {
            button.buttonStyle(.bordered)
        }
    }
}

/// Energy and macros of what is about to be logged.
struct NutrientPreview: View {
    let nutrients: DiaryNutrients?

    var body: some View {
        LabeledContent("nutrition.energy") {
            Text("nutrition.kcal \(NutritionFormat.kcal(nutrients?.energyKcal))")
                .accessibilityIdentifier("nutrition.preview.kcal")
        }
        LabeledContent("nutrition.protein") { Text(verbatim: "\(NutritionFormat.amount(nutrients?.protein)) g") }
        LabeledContent("nutrition.carbs") { Text(verbatim: "\(NutritionFormat.amount(nutrients?.carbohydrate)) g") }
        LabeledContent("nutrition.fat") { Text(verbatim: "\(NutritionFormat.amount(nutrients?.fat)) g") }
    }
}
