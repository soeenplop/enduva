import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

private func session(
    _ id: UUID = UUID(), date: String, sortOrder: Int = 0, kind: String = "endurance", sport: String? = "run",
    status: String = "planned", title: String? = nil, targets: Components.Schemas.SessionTargetsView = .init()
) -> Components.Schemas.PlannedSession {
    Components.Schemas.PlannedSession(
        id: id.uuidString.lowercased(), planId: UUID().uuidString, date: date, originalDate: nil, sortOrder: sortOrder,
        kind: kind, sport: sport, title: title, targets: targets, status: status, createdAt: .now, updatedAt: .now)
}

@Suite struct PlannedWorkoutMappingTests {
    @Test func selectsOpenEnduranceSessionsByDay() {
        let (late, early, moved) = (UUID(), UUID(), UUID())
        let selection = PlannedWorkoutMapping.select([
            session(late, date: "2026-12-17"),
            session(date: "2026-12-16", kind: "strength", sport: nil),
            session(date: "2026-12-16", status: "skipped"),
            session(date: "2026-12-16", status: "done"),
            session(moved, date: "2026-12-16", sortOrder: 1, status: "moved"),
            session(early, date: "2026-12-16", sport: "ride"),
            session(date: "2026-12-18", sport: "other"),
            session(date: "2026-12-18", sport: "rowing_from_the_future"),
        ])

        #expect(selection.workouts.map(\.id) == [early, moved, late])
        #expect(selection.workouts.map(\.activity) == [.cycling, .running, .running])
        #expect(selection.unsupported == 2)
    }

    @Test func mapsSimpleSessionsToGoals() throws {
        let both = try #require(
            PlannedWorkoutMapping.workout(
                session(date: "2026-12-16", title: "Easy", targets: .init(durationS: 3600, distanceM: 10_000))))
        #expect(both.title == "Easy")
        #expect(both.structure == .goal(.distance(metres: 10_000)))
        let time = PlannedWorkoutMapping.workout(session(date: "2026-12-16", targets: .init(durationS: 1800)))
        #expect(time?.structure == .goal(.time(seconds: 1800)))
        let open = PlannedWorkoutMapping.workout(session(date: "2026-12-16", sport: "swim_pool"))
        #expect(open?.structure == .goal(.open))
        #expect(open?.activity == .poolSwimming)
    }

    @Test func mapsAZoneToACustomWorkoutWithAnAlert() {
        let workout = PlannedWorkoutMapping.workout(
            session(date: "2026-12-16", sport: "hike", targets: .init(durationS: 5400, zone: 2)))
        let step = PlannedWorkout.IntervalStep(
            isWork: true, step: .init(goal: .time(seconds: 5400), alert: .heartRateZone(2)))
        #expect(workout?.activity == .hiking)
        #expect(
            workout?.structure == .custom(warmup: nil, blocks: [.init(iterations: 1, steps: [step])], cooldown: nil))
    }

    @Test func mapsIntervalWorkouts() {
        typealias Workout = Components.Schemas.SessionTargetsView.workoutPayload
        let structured = Workout(
            warmup: .init(durationS: 600, target: .init(metric: "heart_rate_zone", zone: 1)),
            blocks: [
                .init(
                    iterations: 5,
                    steps: [
                        .init(purpose: "work", distanceM: 1000, target: .init(metric: "speed", min: 4, max: 4.5)),
                        .init(purpose: "recovery", durationS: 120, target: .init(metric: "heart_rate", min: 9, max: 1)),
                    ]),
                .init(
                    iterations: 1,
                    steps: [.init(purpose: "work", durationS: 300, target: .init(metric: "power", min: 200, max: 250))]),
            ],
            cooldown: .init(target: .init(metric: "vo2", min: 1, max: 2)))
        let workout = PlannedWorkoutMapping.workout(
            session(date: "2026-12-16", targets: .init(durationS: 3600, zone: 4, workout: structured)))

        #expect(
            workout?.structure
                == .custom(
                    warmup: .init(goal: .time(seconds: 600), alert: .heartRateZone(1)),
                    blocks: [
                        .init(
                            iterations: 5,
                            steps: [
                                .init(isWork: true, step: .init(goal: .distance(metres: 1000), alert: .speed(4...4.5))),
                                // A malformed range is dropped, the step stays.
                                .init(isWork: false, step: .init(goal: .time(seconds: 120))),
                            ]),
                        .init(
                            iterations: 1,
                            steps: [
                                .init(isWork: true, step: .init(goal: .time(seconds: 300), alert: .power(200...250)))
                            ]
                        ),
                    ],
                    // An unknown metric gives no alert; neither goal is an open step.
                    cooldown: .init(goal: .open)))
    }
}

/// The Workout app's schedule in memory.
@MainActor final class MockWorkoutScheduler: WorkoutScheduling {
    var isSupported = true
    var maxCount = 15
    var state = WorkoutScheduleAuthorization.authorized
    var answer = WorkoutScheduleAuthorization.authorized
    var unsupported: Set<PlannedWorkout.Activity> = []
    var entries: [ScheduledWorkoutEntry] = []
    var scheduledWorkouts: [PlannedWorkout] = []
    var removed: [UUID] = []
    var removedAll = 0
    var authorizationRequests = 0
    /// Runs while a workout is being scheduled, once.
    var whileScheduling: (() async -> Void)?

    func authorization() async -> WorkoutScheduleAuthorization { state }

    func requestAuthorization() async -> WorkoutScheduleAuthorization {
        authorizationRequests += 1
        state = answer
        return state
    }

    func supports(_ workout: PlannedWorkout) -> Bool { !unsupported.contains(workout.activity) }

    func scheduled() async -> [ScheduledWorkoutEntry] { entries }

    func schedule(_ workout: PlannedWorkout) async {
        if let whileScheduling {
            self.whileScheduling = nil
            await whileScheduling()
        }
        scheduledWorkouts.append(workout)
        entries.append(.init(id: workout.id, day: workout.day))
    }

    func remove(id: UUID) async {
        removed.append(id)
        entries.removeAll { $0.id == id }
    }

    func removeAll() async {
        removedAll += 1
        entries = []
    }
}

@MainActor @Suite struct WorkoutScheduleModelTests {
    let scheduler = MockWorkoutScheduler()
    let defaults: UserDefaults
    let account = UUID()

    init() throws {
        let suite = "WorkoutScheduleModelTests.\(UUID().uuidString)"
        defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
    }

    private func model() -> WorkoutScheduleModel {
        WorkoutScheduleModel(scheduler: scheduler, defaults: defaults, today: { "2026-12-15" })
    }

    private func fetch(
        _ sessions: [Components.Schemas.PlannedSession], requests: Box? = nil
    ) -> (String, String) async throws -> [Components.Schemas.PlannedSession] {
        { from, to in
            requests?.value.append("\(from)…\(to)")
            return sessions.filter { $0.date >= from && $0.date <= to }
        }
    }

    @MainActor final class Box {
        var value: [String] = []
    }

    @Test func isOffUntilEnabledAndAsksForPermission() async {
        let model = model()
        await model.bind(account: account)
        let run = session(date: "2026-12-16")
        await model.sync(sessions: fetch([run]))
        #expect(model.status == .off)
        #expect(scheduler.scheduledWorkouts.isEmpty)

        scheduler.state = .notDetermined
        let requests = Box()
        await model.setEnabled(true, sessions: fetch([run], requests: requests))
        #expect(scheduler.authorizationRequests == 1)
        #expect(requests.value == ["2026-12-15…2026-12-28"])
        #expect(model.isEnabled)
        #expect(model.status == .synced(scheduled: 1, unsupported: 0))
        #expect(scheduler.entries.map(\.id.uuidString) == [run.id.uppercased()])
    }

    @Test func showsDeniedAndUnsupported() async {
        let model = model()
        await model.bind(account: account)
        scheduler.state = .notDetermined
        scheduler.answer = .denied
        await model.setEnabled(true, sessions: fetch([session(date: "2026-12-16")]))
        #expect(model.status == .denied)
        #expect(scheduler.entries.isEmpty)

        scheduler.isSupported = false
        await model.bind(account: account)
        #expect(model.status == .unsupported)
    }

    @Test func reschedulesMovedAndRemovesSkippedSessions() async {
        let model = model()
        await model.bind(account: account)
        let (run, ride, swim) = (UUID(), UUID(), UUID())
        var sessions = [
            session(run, date: "2026-12-16"), session(ride, date: "2026-12-17", sport: "ride"),
            session(swim, date: "2026-12-18", sport: "swim_open_water"),
        ]
        await model.setEnabled(true, sessions: fetch(sessions))
        #expect(scheduler.scheduledWorkouts.count == 3)

        // Unchanged: nothing happens.
        await model.sync(sessions: fetch(sessions))
        #expect(scheduler.scheduledWorkouts.count == 3)
        #expect(scheduler.removed.isEmpty)

        sessions[0] = session(run, date: "2026-12-19", status: "moved")
        sessions[1] = session(ride, date: "2026-12-17", sport: "ride", status: "skipped")
        sessions[2] = session(swim, date: "2026-12-18", sport: "swim_open_water", targets: .init(distanceM: 1500))
        await model.sync(sessions: fetch(sessions))
        #expect(Set(scheduler.removed) == [run, ride, swim])
        #expect(scheduler.entries.map(\.id) == [swim, run])
        #expect(scheduler.entries.map(\.day) == ["2026-12-18", "2026-12-19"])
        #expect(scheduler.scheduledWorkouts.last(where: { $0.id == swim })?.structure == .goal(.distance(metres: 1500)))

        // An archived plan's sessions are no longer listed.
        await model.sync(sessions: fetch([]))
        #expect(scheduler.entries.isEmpty)
        #expect(model.status == .synced(scheduled: 0, unsupported: 0))
    }

    @Test func keepsCompletedAndLimitsToSupportedAndMax() async {
        let model = model()
        await model.bind(account: account)
        let done = UUID()
        scheduler.entries = [.init(id: done, day: "2026-12-15", isComplete: true)]
        scheduler.unsupported = [.poolSwimming]
        scheduler.maxCount = 2
        let sessions = [
            session(done, date: "2026-12-15"), session(date: "2026-12-16"), session(date: "2026-12-17"),
            session(date: "2026-12-17", sport: "swim_pool"), session(date: "2026-12-20", sport: "other"),
        ]
        await model.setEnabled(true, sessions: fetch(sessions))
        #expect(scheduler.removed.isEmpty)
        // The completed workout takes a slot but isn't counted or scheduled again.
        #expect(scheduler.entries.count == 2)
        #expect(scheduler.entries.first?.isComplete == true)
        #expect(scheduler.scheduledWorkouts.map(\.day) == ["2026-12-16"])
        #expect(model.status == .synced(scheduled: 1, unsupported: 2))
    }

    @Test func prunesCompletedWorkoutsAfterAFewDays() async {
        let model = model()
        await model.bind(account: account)
        let (old, recent) = (UUID(), UUID())
        scheduler.entries = [
            .init(id: old, day: "2026-12-11", isComplete: true), .init(id: recent, day: "2026-12-12", isComplete: true),
        ]
        scheduler.maxCount = 2
        let run = UUID()
        await model.setEnabled(true, sessions: fetch([session(run, date: "2026-12-16"), session(date: "2026-12-17")]))
        #expect(scheduler.removed == [old])
        #expect(scheduler.entries.map(\.id) == [recent, run])
        #expect(model.status == .synced(scheduled: 1, unsupported: 0))
    }

    @Test func signOutOrTurningOffDuringASyncRemovesWhatItAdded() async {
        let model = model()
        await model.bind(account: account)
        let sessions = [session(date: "2026-12-16"), session(date: "2026-12-17")]
        scheduler.whileScheduling = { await model.clear() }
        await model.setEnabled(true, sessions: fetch(sessions))
        #expect(scheduler.entries.isEmpty)
        #expect(model.status == .off)

        await model.bind(account: account)
        await model.setEnabled(true, sessions: fetch(sessions))
        #expect(scheduler.entries.count == 2)
        let other = [session(date: "2026-12-18")]
        scheduler.whileScheduling = { await model.setEnabled(false, sessions: self.fetch(other)) }
        await model.sync(sessions: fetch(other))
        #expect(scheduler.entries.isEmpty)
        #expect(model.status == .off)

        // The next sync starts from an empty schedule.
        await model.setEnabled(true, sessions: fetch(other))
        #expect(scheduler.entries.count == 1)
        #expect(model.status == .synced(scheduled: 1, unsupported: 0))
    }

    @Test func turningOffSignOutAndAccountSwitchRemoveTheWorkouts() async {
        let model = model()
        await model.bind(account: account)
        let sessions = [session(date: "2026-12-16")]
        await model.setEnabled(true, sessions: fetch(sessions))
        await model.setEnabled(false, sessions: fetch(sessions))
        #expect(scheduler.entries.isEmpty)
        #expect(model.status == .off)

        await model.setEnabled(true, sessions: fetch(sessions))
        await model.clear()
        #expect(scheduler.entries.isEmpty)
        #expect(scheduler.removedAll == 2)

        // The same account signs in again: still on.
        await model.bind(account: account)
        #expect(model.isEnabled)
        await model.sync(sessions: fetch(sessions))
        #expect(scheduler.entries.count == 1)

        // Another account: not on, and the first account's workouts go.
        await model.bind(account: UUID())
        #expect(!model.isEnabled)
        #expect(scheduler.entries.isEmpty)
        #expect(scheduler.removedAll == 3)
    }

    @Test func aFailedReadKeepsTheSchedule() async {
        let model = model()
        await model.bind(account: account)
        await model.setEnabled(true, sessions: fetch([session(date: "2026-12-16")]))
        await model.sync(sessions: { _, _ in throw PlanUnavailable() })
        #expect(model.status == .failed)
        #expect(scheduler.entries.count == 1)
    }
}
