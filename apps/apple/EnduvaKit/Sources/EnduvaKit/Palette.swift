import SwiftUI

/// The semantic colors of the design tokens (`packages/ui/src/tokens.ts`), light and dark. `Colors.xcassets` is
/// generated from the tokens by `packages/ui/generate-apple-colors.mjs`, so edit the tokens, not the catalog.
public enum Palette {
    public static let background = color("background")
    public static let surface = color("surface")
    /// Inset areas inside a card: icon tiles, chips, notes (`surface-container-low`).
    public static let surfaceMuted = color("surfaceMuted")
    /// Tracks and empty bar segments (`surface-container-high`).
    public static let surfaceStrong = color("surfaceStrong")
    public static let text = color("text")
    public static let muted = color("muted")
    public static let primary = color("primary")
    public static let onPrimary = color("onPrimary")
    /// Amber text and icons (strength); `accent` is for graphics only.
    public static let secondary = color("secondary")
    public static let accent = color("accent")
    public static let onAccent = color("onAccent")
    public static let border = color("border")
    /// Stronger lines than `border`, e.g. the outline of a selected option.
    public static let outline = color("outline")
    public static let success = color("success")
    public static let warning = color("warning")
    public static let danger = color("danger")

    /// Every color asset name above, for the test that checks they all exist in the catalog.
    static let names = [
        "background", "surface", "surfaceMuted", "surfaceStrong", "text", "muted", "primary", "onPrimary", "secondary",
        "accent", "onAccent", "border", "outline", "success", "warning", "danger",
    ]

    private static func color(_ name: String) -> Color {
        Color(name, bundle: .module)
    }
}
