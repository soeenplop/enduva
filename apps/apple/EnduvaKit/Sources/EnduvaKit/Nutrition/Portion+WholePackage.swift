import Foundation

/// The whole package, can or jar (issue #676), the same as the web's `wholePackage` (`apps/web/src/nutrition/diary.ts`).
extension Portion {
    /// One whole package.
    public static let wholePackage = Portion.serving(.package, count: 1)

    /// The g or ml of the food's whole package; nil unless the food knows its package size.
    public static func wholePackageAmount(of food: LoggableFood) -> Double? {
        guard let amount = wholePackage.amount(of: food), amount > 0 else { return nil }
        return amount
    }

    /// Whether `unit` and `count` are exactly one whole package.
    public static func isWholePackage(unit: ServingUnit?, count: Double?) -> Bool {
        guard unit == .package, let count else { return false }
        return abs(count - 1) < 0.000_001
    }
}
