import EnduvaKit
import SwiftUI

/// The Stitch card: `surface` fill, 1-point `border` outline, 12-point radius, 16-point padding.
struct FjordCard<Content: View>: View {
    var spacing: CGFloat = 16
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: spacing) { content }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.surface, in: .rect(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.border))
    }
}

/// The small caps label above a card title (`label-sm`), e.g. "ENDURANCE".
struct Eyebrow: View {
    let text: LocalizedStringKey
    var color: Color = Palette.muted

    var body: some View {
        Text(text).textCase(.uppercase).font(.caption.weight(.semibold)).foregroundStyle(color)
    }
}

/// A card title (`headline-sm`, Manrope 18).
struct CardTitle: View {
    let text: LocalizedStringKey

    var body: some View {
        Text(text).font(.manrope(18, relativeTo: .headline)).foregroundStyle(Palette.text)
            .accessibilityAddTraits(.isHeader)
    }
}

/// A page title (`headline-lg-mobile`, Manrope 24).
struct PageTitle: View {
    let text: LocalizedStringKey

    var body: some View {
        Text(text).font(.manrope(24, relativeTo: .title)).foregroundStyle(Palette.text)
            .accessibilityAddTraits(.isHeader)
    }
}

/// An SF Symbol on a 40-point `surfaceMuted` tile, as the design's icon chips.
struct IconTile: View {
    let systemName: String
    var tint: Color = Palette.primary

    var body: some View {
        Image(systemName: systemName)
            .font(.body)
            .foregroundStyle(tint)
            .frame(width: 40, height: 40)
            .background(Palette.surfaceMuted, in: .rect(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.border))
            .accessibilityHidden(true)
    }
}

/// A status pill (`label-sm` on `surfaceMuted`), e.g. "Coming soon" or "Granted".
struct StatusBadge: View {
    let text: LocalizedStringKey
    var color: Color = Palette.primary

    var body: some View {
        Text(text)
            .font(.caption.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(Palette.surfaceMuted, in: .capsule)
    }
}

/// The user's initials on a circle; Enduva has no profile photos.
struct InitialsAvatar: View {
    let name: String?
    let email: String
    var size: CGFloat = 36

    var body: some View {
        Text(verbatim: Self.initials(name: name, email: email))
            .font(.manrope(size * 0.4, relativeTo: .body))
            .foregroundStyle(Palette.primary)
            .frame(width: size, height: size)
            .background(Palette.surfaceMuted, in: .circle)
            .overlay(Circle().strokeBorder(Palette.border))
            .accessibilityHidden(true)
    }

    /// Up to two initials of the display name, else the first letter of the email.
    static func initials(name: String?, email: String) -> String {
        let words = (name ?? "").split(whereSeparator: \.isWhitespace).prefix(2)
        let letters = words.compactMap(\.first).map(String.init).joined()
        return (letters.isEmpty ? email.first.map(String.init) ?? "?" : letters).uppercased()
    }
}

/// A screen of cards on the `background` page with the design's 16-point gutters.
struct CardPage<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) { content }.padding(16)
        }
        .background(Palette.background)
    }
}

/// The Stitch buttons: full-width `primary` fill, `surface` with a `border` outline, or `danger` fill. 8-point radius.
struct FjordButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, danger }

    let kind: Kind
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, minHeight: 44)
            .padding(.horizontal, 16)
            .foregroundStyle(foreground)
            .background(background, in: .rect(cornerRadius: 8))
            .overlay {
                if kind == .secondary { RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.border) }
            }
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.5)
    }

    private var foreground: Color {
        switch kind {
        case .primary: Palette.onPrimary
        case .secondary: Palette.text
        case .danger: Palette.surface
        }
    }

    private var background: Color {
        switch kind {
        case .primary: Palette.primary
        case .secondary: Palette.surface
        case .danger: Palette.danger
        }
    }
}

extension ButtonStyle where Self == FjordButtonStyle {
    static var fjordPrimary: FjordButtonStyle { FjordButtonStyle(kind: .primary) }
    static var fjordSecondary: FjordButtonStyle { FjordButtonStyle(kind: .secondary) }
    static var fjordDanger: FjordButtonStyle { FjordButtonStyle(kind: .danger) }
}

/// A side note on `surfaceMuted`, e.g. what happens when a consent is declined.
struct NoteBox: View {
    let text: LocalizedStringKey

    var body: some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(Palette.muted)
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.surfaceMuted, in: .rect(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.border))
    }
}
