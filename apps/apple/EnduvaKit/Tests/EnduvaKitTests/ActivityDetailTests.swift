import Foundation
import Testing

@testable import EnduvaKit

private typealias Channel = ActivityStreamPreview.Channel

private func preview(_ channels: [String: Channel]) -> ActivityStreamPreview {
    ActivityStreamPreview(route: [], channels: channels, splits: [])
}

@Suite struct ActivityDetailTests {
    @Test func sparseZoomWindowsOnlyIncludeVisibleSamples() {
        let series = ActivityChartSeries(
            kind: .heartRate, points: [.init(timeS: 10, value: 100), .init(timeS: 60, value: 140)])
        #expect(series.samples(in: 15...55).isEmpty)
        #expect(series.samples(in: 15...60).map(\.value) == [140])
    }

    @Test func routeThumbnailKeepsPrivacyGapsAndDropsIsolatedPoints() {
        let segments = APIActivityDetailSource.decodeSegments(["????", "", "??", "AAAA"])
        #expect(segments.count == 2)
        #expect(segments.map(\.count) == [2, 2])
        #expect(APIActivityDetailSource.decodeSegments([]).isEmpty)
    }

    @Test func decodesAnEncodedPolyline() {
        // The reference example of the encoded polyline format.
        let points = Polyline.decode("_p~iF~ps|U_ulLnnqC_mqNvxq`@")
        #expect(
            points == [
                RoutePoint(latitude: 38.5, longitude: -120.2),
                RoutePoint(latitude: 40.7, longitude: -120.95),
                RoutePoint(latitude: 43.252, longitude: -126.453),
            ])
        #expect(Polyline.decode("").isEmpty)
        // A truncated value ends the route at the last complete point.
        #expect(Polyline.decode("_p~iF~ps|U_ulL").count == 1)
    }

    @Test func turnsARunsSpeedIntoPaceAndDropsStandstillsAndGaps() {
        let speed = Channel(time: [0, 10, 20, 30, 40], values: [4, 0.1, .nan, 0.5, 2.5])
        let series = ActivityChartSeries.series(preview(["speed": speed]), sport: .run)
        #expect(series.map(\.kind) == [.pace])
        // 0.1 m/s is standing still, NaN a gap and 0.5 m/s (33:20 min/km) beyond the 30:00 min/km limit.
        #expect(series[0].points == [.init(timeS: 0, value: 250), .init(timeS: 40, value: 400)])
    }

    @Test func chartsARidesSpeedInKilometresPerHourAndASwimsPacePer100Metres() {
        let speed = Channel(time: [0, 10], values: [10, 1])
        #expect(
            ActivityChartSeries.series(preview(["speed": speed]), sport: .ride)[0].points.map(\.value) == [36, 3.6])
        let swim = ActivityChartSeries.series(preview(["speed": speed]), sport: .swim_pool)[0]
        #expect(swim.kind == .pace)
        #expect(swim.points.map(\.value) == [10, 100])
    }

    @Test func ordersTheChartsAndLeavesOutSeriesWithoutTwoUsablePoints() {
        let channels = [
            "altitude": Channel(time: [0, 10], values: [40, 42]),
            "heartRate": Channel(time: [0, 10, 20], values: [0, 150, 400]),
            "power": Channel(time: [0, 10], values: [200, 210]),
            "speed": Channel(time: [0, 10], values: [3, 3.2]),
        ]
        // Heart rate keeps one plausible point only; power isn't charted (as on the web).
        #expect(ActivityChartSeries.series(preview(channels), sport: .run).map(\.kind) == [.pace, .elevation])
        #expect(ActivityChartSeries.series(preview([:]), sport: .run).isEmpty)
    }

    @Test func buildsSplitRowsFromMovingTimeElseElapsedTime() {
        let rows = ActivitySplitRow.rows([
            .init(index: 0, elapsedS: 260, movingS: 250, distanceM: 1000, avgHeartRate: 150),
            .init(index: 1, elapsedS: 80, movingS: 0, distanceM: 200, avgHeartRate: nil),
            .init(index: 2, elapsedS: 0, movingS: 0, distanceM: 0, avgHeartRate: nil),
        ])
        #expect(rows.map(\.number) == [1, 2, 3])
        #expect(rows.map(\.timeS) == [250, 80, 0])
        #expect(rows.map(\.speedMps) == [4, 2.5, nil])
        #expect(rows[0].avgHeartRate == 150)
        #expect(ActivityFormat.pace(speedMps: 4, sport: .run) == "4:10 min/km")
    }
}
