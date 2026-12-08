import Foundation

/// Food barcodes as the catalog's lookup takes them (`GET /v1/foods/off/{barcode}`, task 3.2).
public enum Barcode {
    /// The digits of a GTIN (EAN-8, UPC-A, EAN-13, GTIN-14) with a correct GS1 check digit; nil for anything else,
    /// like the API's `isGtin`.
    public static func gtin(_ payload: String) -> String? {
        let digits = payload.filter { !$0.isWhitespace && $0 != "-" }
        guard (8...14).contains(digits.count), digits.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
        // From the right, the check digit has weight 1, then the weights alternate 3, 1, 3, …
        let sum = digits.reversed().enumerated().reduce(0) { total, item in
            total + (item.element.wholeNumberValue ?? 0) * (item.offset % 2 == 1 ? 3 : 1)
        }
        return sum % 10 == 0 ? digits : nil
    }
}
