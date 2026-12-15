import EnduvaKit
import Foundation
import HealthKit
import WorkoutKit

/// The Workout app's schedule through WorkoutKit (task 4.4). A planned workout becomes a `WorkoutPlan` with the planned
/// session's id, scheduled on its day; `WorkoutScheduleModel` (EnduvaKit, tested with a mock) decides what goes there.
@MainActor final class WorkoutKitScheduler: WorkoutScheduling {
    private var scheduler: WorkoutScheduler { .shared }

    var isSupported: Bool { WorkoutScheduler.isSupported }
    var maxCount: Int { WorkoutScheduler.maxAllowedScheduledWorkoutCount }

    func authorization() async -> WorkoutScheduleAuthorization {
        await Self.currentAuthorization()
    }

    func requestAuthorization() async -> WorkoutScheduleAuthorization {
        Self.authorization(await scheduler.requestAuthorization())
    }

    func supports(_ workout: PlannedWorkout) -> Bool {
        let (activity, location) = Self.activity(workout.activity)
        switch workout.structure {
        case .goal(let goal):
            return SingleGoalWorkout.supportsActivity(activity)
                && SingleGoalWorkout.supportsGoal(Self.goal(goal), activity: activity, location: location)
        case .custom(let warmup, let blocks, let cooldown):
            let steps = [warmup, cooldown].compactMap(\.self) + blocks.flatMap { $0.steps.map(\.step) }
            return CustomWorkout.supportsActivity(activity)
                && steps.allSatisfy {
                    CustomWorkout.supportsGoal(Self.goal($0.goal), activity: activity, location: location)
                }
        }
    }

    func scheduled() async -> [ScheduledWorkoutEntry] {
        await scheduler.scheduledWorkouts.map {
            ScheduledWorkoutEntry(id: $0.plan.id, day: Self.day($0.date), isComplete: $0.complete)
        }
    }

    func schedule(_ workout: PlannedWorkout) async {
        guard let date = Self.date(workout.day) else { return }
        await scheduler.schedule(WorkoutPlan(Self.workout(workout), id: workout.id), at: date)
    }

    func remove(id: UUID) async {
        for scheduled in await scheduler.scheduledWorkouts where scheduled.plan.id == id {
            await scheduler.remove(scheduled.plan, at: scheduled.date)
        }
    }

    func removeAll() async {
        // Without permission nothing of ours is scheduled.
        guard await Self.currentAuthorization() == .authorized else { return }
        await scheduler.removeAllWorkouts()
    }

    // MARK: - Mapping

    /// Read off the main actor: WorkoutKit's state isn't Sendable.
    @concurrent nonisolated private static func currentAuthorization() async -> WorkoutScheduleAuthorization {
        authorization(await WorkoutScheduler.shared.authorizationState)
    }

    nonisolated private static func authorization(_ state: WorkoutScheduler.AuthorizationState)
        -> WorkoutScheduleAuthorization
    {
        switch state {
        case .authorized: .authorized
        case .notDetermined: .notDetermined
        default: .denied
        }
    }

    private static func activity(_ activity: PlannedWorkout.Activity) -> (
        HKWorkoutActivityType, HKWorkoutSessionLocationType
    ) {
        switch activity {
        case .running: (.running, .outdoor)
        case .cycling: (.cycling, .outdoor)
        case .hiking: (.hiking, .outdoor)
        case .poolSwimming: (.swimming, .indoor)
        case .openWaterSwimming: (.swimming, .outdoor)
        }
    }

    private static func workout(_ workout: PlannedWorkout) -> WorkoutPlan.Workout {
        let (activity, location) = activity(workout.activity)
        switch workout.structure {
        case .goal(let goal):
            let swimming: HKWorkoutSwimmingLocationType =
                switch workout.activity {
                case .poolSwimming: .pool
                case .openWaterSwimming: .openWater
                default: .unknown
                }
            return .goal(
                SingleGoalWorkout(
                    activity: activity, location: location, swimmingLocation: swimming, goal: Self.goal(goal)))
        case .custom(let warmup, let blocks, let cooldown):
            func step(_ step: PlannedWorkout.Step) -> WorkoutStep {
                // An alert the Workout app doesn't take for this activity is left out; the step stays.
                let alert = step.alert.map(Self.alert).flatMap {
                    CustomWorkout.supportsAlert($0, activity: activity, location: location) ? $0 : nil
                }
                return WorkoutStep(goal: Self.goal(step.goal), alert: alert)
            }
            return .custom(
                CustomWorkout(
                    activity: activity, location: location, displayName: workout.title, warmup: warmup.map(step),
                    blocks: blocks.map { block in
                        IntervalBlock(
                            steps: block.steps.map { IntervalStep($0.isWork ? .work : .recovery, step: step($0.step)) },
                            iterations: block.iterations)
                    },
                    cooldown: cooldown.map(step)))
        }
    }

    private static func goal(_ goal: PlannedWorkout.Goal) -> WorkoutGoal {
        switch goal {
        case .open: .open
        case .time(let seconds): .time(seconds, .seconds)
        case .distance(let metres): .distance(metres, .meters)
        }
    }

    private static func alert(_ alert: PlannedWorkout.Alert) -> any WorkoutAlert {
        switch alert {
        case .heartRateZone(let zone): HeartRateZoneAlert(zone: zone)
        case .heartRate(let range): HeartRateRangeAlert.heartRate(range)
        case .speed(let range): SpeedRangeAlert.speed(range, unit: .metersPerSecond)
        case .cadence(let range): CadenceRangeAlert.cadence(range)
        case .power(let range): PowerRangeAlert.power(range, unit: .watts)
        }
    }

    /// The day (`yyyy-MM-dd`) as the date components WorkoutKit schedules on.
    private static func date(_ day: String) -> DateComponents? {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return DateComponents(year: parts[0], month: parts[1], day: parts[2])
    }

    private static func day(_ date: DateComponents) -> String {
        String(format: "%04d-%02d-%02d", date.year ?? 0, date.month ?? 0, date.day ?? 0)
    }
}
