import Foundation
import OpenAPIRuntime

/// The API's timestamps: JavaScript's `toISOString` sends milliseconds (`2026-11-27T08:00:00.123Z`), while rows that
/// Postgres renders with `to_jsonb` carry only the fraction digits they need, none at a whole second
/// (`2026-12-08T07:00:00+00:00`). Both are valid `date-time`s, so this reads either and writes milliseconds. The
/// runtime's `.iso8601WithFractionalSeconds` refuses a timestamp without a fraction (issue #519).
public struct EnduvaDateTranscoder: DateTranscoder, @unchecked Sendable {
    private let lock = NSLock()
    private let fractional = ISO8601DateFormatter()
    private let whole = ISO8601DateFormatter()

    public init() {
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        whole.formatOptions = [.withInternetDateTime]
    }

    public func encode(_ date: Date) throws -> String {
        lock.withLock { fractional.string(from: date) }
    }

    public func decode(_ string: String) throws -> Date {
        let date = lock.withLock { fractional.date(from: string) ?? whole.date(from: string) }
        guard let date else {
            throw DecodingError.dataCorrupted(
                .init(codingPath: [], debugDescription: "Expected an ISO 8601 date-time: \(string)"))
        }
        return date
    }
}
