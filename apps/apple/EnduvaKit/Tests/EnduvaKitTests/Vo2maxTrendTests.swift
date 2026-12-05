import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

@Suite struct Vo2maxTrendTests {
    @Test func marksEstimatesAndSortsTheDays() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "Europe/Berlin"))
        let trend = Components.Schemas.Vo2maxTrend(days: [
            .init(date: "2026-11-03", value: 47.5, source: .estimate),
            .init(date: "2026-11-01", value: 48.2, source: .apple_health),
            .init(date: "not-a-day", value: 50, source: .apple_health),
        ])

        let points = APIVo2maxSource.points(trend, calendar: calendar)

        #expect(points.map(\.value) == [48.2, 47.5])
        #expect(points.map(\.isEstimate) == [false, true])
        #expect(points.first?.date == calendar.date(from: DateComponents(year: 2026, month: 11, day: 1)))
    }
}
