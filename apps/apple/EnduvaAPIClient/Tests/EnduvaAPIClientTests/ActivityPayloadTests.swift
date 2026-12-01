import EnduvaAPIClient
import Foundation
import Testing

/// The synced activity payload as the generated model encodes it: `nil` properties are left out, which the API reads as
/// `null` (ADR-0003 → The activity payload on the wire). The same JSON is parsed by the contract tests
/// (apps/api/test/activity-contract.test.ts), so a change on either side fails one of them.
@Test func encodesAnActivityWithoutMeasurementsAsTheContractExpects() throws {
    let activity = Components.Schemas.ActivityData(
        sport: .swim_pool,
        startedAt: Date(timeIntervalSince1970: 1_795_500_000),
        timeZone: "Europe/Berlin",
        durationS: 1800,
        source: .healthkit,
        externalId: "6F9619FF-8B86-D011-B42D-00CF4FC964FF",
        laps: [.init(index: 0, kind: .pool_length, startOffsetS: 0, durationS: 31.5, distanceM: 25)]
    )
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .iso8601
    encoder.outputFormatting = [.sortedKeys]
    let encoded = try JSONSerialization.jsonObject(with: encoder.encode(activity)) as? NSDictionary

    var root = URL(fileURLWithPath: #filePath)
    for _ in 0..<6 { root.deleteLastPathComponent() }
    let fixture = root.appending(path: "apps/api/test/fixtures/swift-activity.json")
    let expected = try JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? NSDictionary
    #expect(encoded == expected)
    #expect(encoded?["title"] == nil)
}
