import SwiftUI

/// The Stitch "Enduva Nordic" mark (`assets/brand/final`): an outlined bolt in a rounded `primary` square, as in the
/// landing header. The bolt is Material Symbols Outlined `bolt` (Apache License 2.0, see the acknowledgements in
/// Settings). Use it on the app's own screens; the home screen icon comes from `AppIcon.icon`.
public struct BrandMark: View {
    public init() {}

    public var body: some View {
        Canvas { context, size in
            let side = min(size.width, size.height)
            let scale = side / 32
            let origin = CGPoint(x: (size.width - side) / 2, y: (size.height - side) / 2)
            let tile = CGRect(origin: origin, size: CGSize(width: side, height: side))
            context.fill(Path(roundedRect: tile, cornerRadius: 8 * scale), with: .color(Palette.primary))
            let transform = CGAffineTransform(translationX: origin.x, y: origin.y).scaledBy(x: scale, y: scale)
            context.fill(Self.bolt.applying(transform), with: .color(Palette.onPrimary), style: FillStyle(eoFill: true))
        }
        .aspectRatio(1, contentMode: .fit)
        .accessibilityHidden(true)
    }

    /// The glyph's outer outline and inner cut-out on Material's 960-unit grid (y from −960 to 0).
    nonisolated static let outer: [CGPoint] = [
        (320, -80), (360, -360), (160, -360), (520, -880), (600, -880), (560, -560), (800, -560), (400, -80),
    ].map { CGPoint(x: $0.0, y: $0.1) }
    nonisolated static let inner: [CGPoint] = [
        (393, -165), (672, -500), (492, -500), (528, -786), (275, -420), (429, -420),
    ].map { CGPoint(x: $0.0, y: $0.1) }

    /// The bolt on the mark's 32-point grid: `translate(7 25) scale(0.01875)`, as in the landing `BrandMark`.
    nonisolated static let bolt: Path = {
        var path = Path()
        path.addLines(outer)
        path.closeSubpath()
        path.addLines(inner)
        path.closeSubpath()
        return path.applying(CGAffineTransform(translationX: 7, y: 25).scaledBy(x: 0.01875, y: 0.01875))
    }()
}
