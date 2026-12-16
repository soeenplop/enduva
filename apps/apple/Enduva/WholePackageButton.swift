import EnduvaKit
import SwiftUI

/// One tap logs the whole package, can or jar (issue #676): it switches the unit to the food's `package` serving with a
/// count of 1. Shown only when the food knows its package size.
struct WholePackageButton: View {
    let food: LoggableFood
    @Binding var unit: ServingUnit?
    @Binding var amount: Double?

    var body: some View {
        if let packageAmount = Portion.wholePackageAmount(of: food) {
            let selected = Portion.isWholePackage(unit: unit, count: amount)
            let button = Button {
                unit = .package
                amount = 1
            } label: {
                HStack {
                    Text("nutrition.wholePackage")
                        .font(.subheadline.weight(.semibold))
                    Spacer()
                    Text(verbatim: "\(NutritionFormat.amount(packageAmount)) \(NutritionFormat.unit(food.basis))")
                        .font(.subheadline)
                        .monospacedDigit()
                }
                .frame(maxWidth: .infinity, minHeight: 30)
            }
            .accessibilityIdentifier("nutrition.wholePackage")
            .accessibilityAddTraits(selected ? .isSelected : [])

            if selected {
                button.buttonStyle(.borderedProminent)
            } else {
                button.buttonStyle(.bordered)
            }
        }
    }
}
