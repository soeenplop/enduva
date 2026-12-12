import EnduvaAPIClient
import Foundation
import OpenAPIRuntime
import Testing

/// An activity detail as `GET /v1/activities/{id}` sends it. The API renders the row with Postgres `to_jsonb`, so a
/// timestamp has as many fraction digits as it needs and none at a whole second. A HealthKit import is pushed at whole
/// seconds, so its `startedAt` has no fraction (issue #519).
private func activityBody(sport: String, startedAt: String, streams: String) -> String {
    """
    {"id":"4d1c9a52-0f1e-4c8b-9a51-2f7f4c3e8d10","version":3,"sport":"\(sport)","subType":null,
    "startedAt":"\(startedAt)","timeZone":"Europe/Berlin","durationS":1800,"movingTimeS":null,"distanceM":1500,
    "elevationGainM":null,"avgHeartRate":141.5,"maxHeartRate":163,"avgSpeedMps":0.83,"maxSpeedMps":null,
    "avgCadence":null,"energyKcal":402.7,"rpe":null,"title":null,"description":null,"privateNotes":null,
    "source":"healthkit","externalId":"6F9619FF-8B86-D011-B42D-00CF4FC964FF","device":"Apple Watch",
    "pace":{"unitM":100,"seconds":120.48},"createdAt":"2026-12-08T18:02:11.483021+00:00",
    "updatedAt":"2026-12-08T18:02:12+00:00",
    "laps":[{"index":0,"kind":"pool_length","startOffsetS":0,"durationS":31.5,"distanceM":25,"avgHeartRate":null,
    "avgSpeedMps":null}]\(streams)}
    """
}

private let streams = """
    ,"streams":{"sampleCount":1800,"durationS":1800,"channels":["lat","lng","distance","heartRate","speed"],
    "preview":{"heartRate":{"time":[0,900,1800],"values":[120,145,160]},"speed":{"time":[0,1800],"values":[2.9,3.1]}},
    "routePolyline":"_p~iF~ps|U_ulLnnqC","splits":[{"index":1,"startS":0,"endS":330,"elapsedS":330,"movingS":328,
    "distanceM":1000,"avgHeartRate":138.2,"maxHeartRate":151}],"updatedAt":"2026-12-08T18:03:00+00:00"}
    """

@Test(arguments: [
    ("run", "2026-12-08T07:00:00+00:00", streams),
    ("swim_pool", "2026-12-03T17:30:00+00:00", ""),
    ("run", "2026-12-08T07:00:00.25+00:00", streams),
])
func decodesAnActivityDetailWithTheTimestampsPostgresRenders(sport: String, startedAt: String, streams: String)
    async throws
{
    let transport = StubTransport(
        status: .ok, headers: json, body: activityBody(sport: sport, startedAt: startedAt, streams: streams))
    let client = Client.enduva(serverURL: server, transport: transport) { "token" }
    let activity = try await client.getActivity(path: .init(id: "4d1c9a52-0f1e-4c8b-9a51-2f7f4c3e8d10")).ok.body.json
    let whole = try #require(ISO8601DateFormatter().date(from: String(startedAt.prefix(19)) + "Z"))
    // The fraction, if any, between the seconds and the offset: ".25" in "07:00:00.25+00:00".
    let fractionDigits = String(startedAt.dropFirst(19).prefix { $0 != "+" })
    let fraction = try #require(Double("0" + fractionDigits))
    #expect(abs(activity.startedAt.timeIntervalSince(whole) - fraction) < 0.001)
    #expect(activity.streams?.splits.count == (streams.isEmpty ? nil : 1))
}

@Test func readsTimestampsWithAndWithoutFractionAndWritesMilliseconds() throws {
    let transcoder = EnduvaDateTranscoder()
    let whole = try transcoder.decode("2026-12-08T07:00:00Z")
    #expect(try transcoder.decode("2026-12-08T08:00:00+01:00") == whole)
    #expect(abs(try transcoder.decode("2026-12-08T07:00:00.123456+00:00").timeIntervalSince(whole) - 0.123) < 0.001)
    #expect(try transcoder.encode(whole.addingTimeInterval(0.5)) == "2026-12-08T07:00:00.500Z")
    #expect(throws: DecodingError.self) { try transcoder.decode("2026-12-08") }
}
