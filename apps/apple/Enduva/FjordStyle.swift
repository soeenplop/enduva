import EnduvaKit
import SwiftUI
import UIKit

/// The Nordic Fjord look on top of native components (docs/design/design-system.md, "iPhone app"): Manrope titles,
/// `primary` tint, 8-point buttons and inputs, and lists as `surface` cards on the `background` page.
enum FjordStyle {
    /// Registers Manrope and sets it for navigation titles. Called once at launch.
    static func apply() {
        Typography.registerFonts()
        let bar = UINavigationBar.appearance()
        if let large = UIFont(name: "Manrope-ExtraBold", size: 32) {
            bar.largeTitleTextAttributes = [.font: UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: large)]
        }
        if let inline = UIFont(name: "Manrope-Bold", size: 17) {
            bar.titleTextAttributes = [.font: UIFontMetrics(forTextStyle: .headline).scaledFont(for: inline)]
        }
    }
}

/// An input after the design system: `surface` fill, 1-point `border` outline, 8-point radius.
struct FjordTextFieldStyle: TextFieldStyle {
    // swiftlint:disable:next identifier_name
    func _body(configuration: TextField<Self._Label>) -> some View {
        configuration
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(Palette.surface, in: .rect(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.border))
    }
}

extension TextFieldStyle where Self == FjordTextFieldStyle {
    static var fjord: FjordTextFieldStyle { FjordTextFieldStyle() }
}

extension View {
    /// The app-wide Fjord defaults: `primary` tint and 8-point button shapes.
    func fjordDefaults() -> some View {
        tint(Palette.primary).buttonBorderShape(.roundedRectangle(radius: 8)).foregroundStyle(Palette.text)
    }

    /// A list or form on the `background` page.
    func fjordList() -> some View {
        scrollContentBackground(.hidden).background(Palette.background)
    }

    /// A list section's rows as a `surface` card with `border` separators.
    func fjordCard() -> some View {
        listRowBackground(Palette.surface).listRowSeparatorTint(Palette.border)
    }
}
