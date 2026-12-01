#if DEBUG
    import EnduvaKit
    import Foundation

    /// Synthetic activities for previews and the UI tests' fixture launch (`-ui-test-activity-fixtures`): never real
    /// health data.
    enum ActivityFixtures {
        static let launchArgument = "-ui-test-activity-fixtures"

        static let items: [SyncItem<ActivityData>] = {
            let now = Date.now
            return [
                item(
                    ActivityData(
                        sport: .run, startedAt: now.addingTimeInterval(-3600 * 2), timeZone: "Europe/Berlin",
                        durationS: 3948, distanceM: 14_200, elevationGainM: 145, avgHeartRate: 162, rpe: 7,
                        title: "Tempo run by the lake", source: .healthkit, laps: [])),
                item(
                    ActivityData(
                        sport: .ride, startedAt: now.addingTimeInterval(-86_400 * 1.2), timeZone: "Europe/Berlin",
                        durationS: 6500, distanceM: 54_800, avgHeartRate: 141, avgSpeedMps: 8.44,
                        title: "Fjord loop endurance ride", source: .fit, laps: [])),
                item(
                    ActivityData(
                        sport: .swim_pool, startedAt: now.addingTimeInterval(-86_400 * 2.3), timeZone: "Europe/Berlin",
                        durationS: 2530, distanceM: 2200, avgHeartRate: 138, source: .healthkit, laps: []),
                    pending: true),
            ]
        }()

        private static func item(_ activity: ActivityData, pending: Bool = false) -> SyncItem<ActivityData> {
            SyncItem(id: .v7(), version: 1, payload: activity, pending: pending)
        }
    }
#endif
