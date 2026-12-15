import Foundation
import Testing

@testable import EnduvaKit

private let monday = Date(timeIntervalSince1970: 1_795_996_800)  // Mon, 30 Nov 2026, 00:00 UTC

private func item(_ sport: ActivitySport, start: TimeInterval, distanceM: Double? = 10_000) -> SyncItem<ActivityData> {
    SyncItem(
        id: .v7(), version: 1,
        payload: ActivityData(
            sport: sport, startedAt: monday.addingTimeInterval(start), timeZone: "UTC", durationS: 3600,
            distanceM: distanceM, source: .manual, laps: []),
        pending: false)
}

@Suite struct ActivityListingTests {
    @Test func listsNewestFirstAndFiltersBySport() {
        let run = item(.run, start: 0)
        let ride = item(.ride, start: 3600)
        let newerRun = item(.run, start: 7200)
        let all = ActivityListing.visible([run, ride, newerRun], sport: nil)
        #expect(all.map(\.id) == [newerRun.id, ride.id, run.id])
        #expect(ActivityListing.visible([run, ride, newerRun], sport: .run).map(\.id) == [newerRun.id, run.id])
        #expect(ActivityListing.visible([run], sport: .swim_pool).isEmpty)
    }

    @Test func sumsTheDistanceOfTheWeekContainingTheDate() {
        var calendar = Calendar(identifier: .iso8601)
        calendar.timeZone = .gmt
        let items = [
            item(.run, start: 3600), item(.ride, start: 86_400 * 6), item(.hike, start: 86_400, distanceM: nil),
            item(.run, start: -60), item(.run, start: 86_400 * 7),
        ]
        #expect(
            ActivityListing.weekDistanceM(items, containing: monday.addingTimeInterval(86_400), calendar: calendar)
                == 20_000)
    }

    @Test func averageSpeedFallsBackToDistanceOverMovingTime() {
        var activity = item(.run, start: 0).payload
        #expect(activity.averageSpeedMps == 10_000.0 / 3600)
        activity.movingTimeS = 2000
        #expect(activity.averageSpeedMps == 5)
        activity.avgSpeedMps = 4
        #expect(activity.averageSpeedMps == 4)
        activity.avgSpeedMps = nil
        activity.distanceM = nil
        #expect(activity.averageSpeedMps == nil)
    }

    @Test func formatsLikeTheWeb() {
        let en = Locale(identifier: "en"), de = Locale(identifier: "de")
        #expect(ActivityFormat.distance(14_230, sport: .run, locale: en) == "14.2 km")
        #expect(ActivityFormat.distance(14_230, sport: .run, locale: de) == "14,2 km")
        #expect(ActivityFormat.distance(2200, sport: .swim_pool, locale: de) == "2.200 m")
        #expect(ActivityFormat.clock(3948) == "1:05:48")
        #expect(ActivityFormat.clock(2530) == "42:10")
        #expect(ActivityFormat.heartRate(161.6) == "162 bpm")
        #expect(ActivityFormat.elevation(1450.4, locale: en) == "+1,450 m")

        var run = item(.run, start: 0).payload
        run.durationS = 3948
        run.distanceM = 14_200
        #expect(ActivityFormat.pace(run, locale: en) == "4:38 min/km")
        var swim = item(.swim_pool, start: 0).payload
        swim.durationS = 2530
        swim.distanceM = 2200
        #expect(ActivityFormat.pace(swim, locale: en) == "1:55 min/100 m")
        var ride = item(.ride, start: 0).payload
        ride.avgSpeedMps = 30.4 / 3.6
        #expect(ActivityFormat.pace(ride, locale: de) == "30,4 km/h")
    }
}
