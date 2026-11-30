import CoreText
import SwiftUI

/// Manrope (SIL Open Font License 1.1), the design system's headline and number face, bundled as static Bold and
/// ExtraBold instances of the Fontsource latin subset (`Fonts/`). Body text stays in the system font, which keeps
/// native lists and forms and Dynamic Type as they are.
public enum Typography {
    /// Registers the bundled fonts for this process. Safe to call more than once; the apps call it at launch.
    public static func registerFonts() {
        _ = registered
    }

    private static let registered: Void = {
        for name in ["Manrope-Bold", "Manrope-ExtraBold"] {
            guard let url = Bundle.module.url(forResource: name, withExtension: "ttf", subdirectory: "Fonts") else {
                continue
            }
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
    }()
}

extension Font {
    /// Manrope Bold at `size` points, scaling with Dynamic Type like `style` (headline tokens, metrics).
    public static func manrope(_ size: CGFloat, relativeTo style: Font.TextStyle) -> Font {
        .custom("Manrope-Bold", size: size, relativeTo: style)
    }

    /// Manrope ExtraBold, for the large titles (`headline-lg`, `display`).
    public static func manropeExtraBold(_ size: CGFloat, relativeTo style: Font.TextStyle) -> Font {
        .custom("Manrope-ExtraBold", size: size, relativeTo: style)
    }
}
