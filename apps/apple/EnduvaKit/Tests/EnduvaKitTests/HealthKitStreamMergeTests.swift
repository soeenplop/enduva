import Testing

@testable import EnduvaKit

@Suite struct HealthKitStreamMergeTests {
    @Test func conflictingCumulativeDistancesKeepRemoteSamplesAtLocalGaps() {
        let local = ActivityStreamPayload(time: [0, 2, 4], distance: [0, 25, 30])
        let remote = ActivityStreamPayload(time: [1, 3], distance: [10, 20])

        let merged = local.mergingSamples(onto: remote)

        #expect(merged.isValid)
        #expect(merged.time == [0, 1, 2, 3, 4])
        #expect(merged.distance == [0, 10, 20, 20, 30])
    }
}
