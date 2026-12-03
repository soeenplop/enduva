#if DEBUG
    import EnduvaKit
    import SwiftUI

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

        /// A synthetic stream preview for the first activity (a loop, heart rate, speed, altitude and 1 km splits);
        /// the others have no stream.
        static func preview(for id: UUID) async throws -> ActivityStreamPreview? {
            id == items[0].id ? preview : nil
        }

        static let preview: ActivityStreamPreview = {
            let route = (0...120).map { step in
                let angle = Double(step) / 120 * 2 * .pi
                return RoutePoint(latitude: 52.44 + 0.0203 * sin(angle), longitude: 13.21 + 0.0333 * cos(angle))
            }
            let time = (0..<200).map { Double($0) * 3948 / 199 }
            let channel = { (value: (Double) -> Double) in
                ActivityStreamPreview.Channel(time: time, values: time.map(value))
            }
            let splits = (0..<15).map { index in
                let distance: Double = index == 14 ? 200 : 1000
                return ActivityStreamPreview.Split(
                    index: index, elapsedS: distance / 3.6 + 4, movingS: distance / (3.5 + 0.02 * Double(index)),
                    distanceM: distance, avgHeartRate: 150 + Double(index))
            }
            return ActivityStreamPreview(
                route: route,
                channels: [
                    "speed": channel { 3.6 + 0.3 * sin($0 / 300) },
                    "heartRate": channel { 140 + 30 * $0 / 3948 },
                    "altitude": channel { 40 + 10 * sin($0 / 600) },
                ],
                splits: splits)
        }()

        /// The fixture launch's list: edits and deletes change the fixtures in memory, as a synced change would.
        struct ListView: View {
            @State private var activities = ActivityFixtures.items

            var body: some View {
                ActivityListView(
                    activities: activities, refresh: {}, loadPreview: ActivityFixtures.preview(for:),
                    save: { id, activity in
                        guard let index = activities.firstIndex(where: { $0.id == id }) else { return .failed }
                        let old = activities[index]
                        activities[index] = SyncItem(
                            id: id, version: old.version + 1, payload: activity, pending: old.pending)
                        return .synced
                    },
                    delete: { id in
                        activities.removeAll { $0.id == id }
                        return .synced
                    },
                    healthImport: { EmptyView() })
            }
        }

        private static func item(_ activity: ActivityData, pending: Bool = false) -> SyncItem<ActivityData> {
            SyncItem(id: .v7(), version: 1, payload: activity, pending: pending)
        }
    }
#endif
