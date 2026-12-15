import EnduvaAPIClient
import Foundation

/// A planned endurance session as the Workout app on the Apple Watch gets it (task 4.4), without WorkoutKit so the
/// mapping and the reconcile are testable. The app turns it into a WorkoutKit `WorkoutPlan` whose id is `id`.
public struct PlannedWorkout: Codable, Hashable, Sendable, Identifiable {
    public enum Activity: String, Codable, Hashable, Sendable {
        case running, cycling, hiking, poolSwimming, openWaterSwimming
    }

    /// When a step (or a goal workout) ends.
    public enum Goal: Codable, Hashable, Sendable {
        case open
        case time(seconds: Double)
        case distance(metres: Double)
    }

    /// What the Watch alerts on during a step. Ranges in SI units: bpm, m/s, per minute, W.
    public enum Alert: Codable, Hashable, Sendable {
        case heartRateZone(Int)
        case heartRate(ClosedRange<Double>)
        case speed(ClosedRange<Double>)
        case cadence(ClosedRange<Double>)
        case power(ClosedRange<Double>)
    }

    public struct Step: Codable, Hashable, Sendable {
        public var goal: Goal
        public var alert: Alert?

        public init(goal: Goal, alert: Alert? = nil) {
            self.goal = goal
            self.alert = alert
        }
    }

    public struct IntervalStep: Codable, Hashable, Sendable {
        public var isWork: Bool
        public var step: Step

        public init(isWork: Bool, step: Step) {
            self.isWork = isWork
            self.step = step
        }
    }

    public struct Block: Codable, Hashable, Sendable {
        public var iterations: Int
        public var steps: [IntervalStep]

        public init(iterations: Int, steps: [IntervalStep]) {
            self.iterations = iterations
            self.steps = steps
        }
    }

    public enum Structure: Codable, Hashable, Sendable {
        /// One goal, no alerts: a WorkoutKit goal workout.
        case goal(Goal)
        /// A custom workout: warm-up, interval blocks, cool-down.
        case custom(warmup: Step?, blocks: [Block], cooldown: Step?)
    }

    /// The planned session's id.
    public let id: UUID
    /// The local day (`yyyy-MM-dd`) it is planned for.
    public var day: String
    public var activity: Activity
    public var title: String?
    public var structure: Structure

    public init(id: UUID, day: String, activity: Activity, title: String? = nil, structure: Structure) {
        self.id = id
        self.day = day
        self.activity = activity
        self.title = title
        self.structure = structure
    }
}

/// The planned sessions that go to the Watch, and how many open endurance sessions can't.
public struct PlannedWorkoutSelection: Equatable, Sendable {
    public var workouts: [PlannedWorkout]
    /// Open endurance sessions of a sport the Workout app doesn't schedule (e.g. `other`).
    public var unsupported: Int

    public init(workouts: [PlannedWorkout], unsupported: Int) {
        self.workouts = workouts
        self.unsupported = unsupported
    }
}

/// Maps the plans API's sessions to `PlannedWorkout`s.
public enum PlannedWorkoutMapping {
    /// The open (`planned`, `moved`) endurance sessions, by day and order; other kinds and statuses are left out.
    public static func select(_ sessions: [Components.Schemas.PlannedSession]) -> PlannedWorkoutSelection {
        var selection = PlannedWorkoutSelection(workouts: [], unsupported: 0)
        let open = sessions.filter { $0.kind == "endurance" && ($0.status == "planned" || $0.status == "moved") }
        for session in open.sorted(by: { ($0.date, $0.sortOrder) < ($1.date, $1.sortOrder) }) {
            if let workout = workout(session) {
                selection.workouts.append(workout)
            } else {
                selection.unsupported += 1
            }
        }
        return selection
    }

    /// The session as a workout; nil for a sport the Workout app doesn't schedule or a malformed id.
    static func workout(_ session: Components.Schemas.PlannedSession) -> PlannedWorkout? {
        guard let id = UUID(uuidString: session.id), let activity = activity(session.sport) else { return nil }
        return PlannedWorkout(
            id: id, day: session.date, activity: activity, title: session.title,
            structure: structure(session.targets))
    }

    static func activity(_ sport: String?) -> PlannedWorkout.Activity? {
        switch sport {
        case "run": .running
        case "ride": .cycling
        case "hike": .hiking
        case "swim_pool": .poolSwimming
        case "swim_open_water": .openWaterSwimming
        default: nil
        }
    }

    /// A structured workout as a custom workout; otherwise one goal (distance before time), as a custom workout with a
    /// heart-rate zone alert when the session has a zone.
    static func structure(_ targets: Components.Schemas.SessionTargetsView) -> PlannedWorkout.Structure {
        if let workout = targets.workout {
            let warmup = workout.warmup.map {
                step(durationS: $0.durationS, distanceM: $0.distanceM, target: $0.target.map(target))
            }
            let cooldown = workout.cooldown.map {
                step(durationS: $0.durationS, distanceM: $0.distanceM, target: $0.target.map(target))
            }
            let blocks = workout.blocks.map { block in
                PlannedWorkout.Block(
                    iterations: block.iterations,
                    steps: block.steps.map {
                        PlannedWorkout.IntervalStep(
                            isWork: $0.purpose != "recovery",
                            step: step(durationS: $0.durationS, distanceM: $0.distanceM, target: $0.target.map(target)))
                    })
            }
            return .custom(warmup: warmup, blocks: blocks, cooldown: cooldown)
        }
        let goal = goal(durationS: targets.durationS, distanceM: targets.distanceM)
        guard let zone = targets.zone else { return .goal(goal) }
        let work = PlannedWorkout.IntervalStep(isWork: true, step: .init(goal: goal, alert: .heartRateZone(zone)))
        return .custom(warmup: nil, blocks: [.init(iterations: 1, steps: [work])], cooldown: nil)
    }

    static func goal(durationS: Double?, distanceM: Double?) -> PlannedWorkout.Goal {
        if let distanceM { return .distance(metres: distanceM) }
        if let durationS { return .time(seconds: durationS) }
        return .open
    }

    /// A step target's fields; the API has one payload type per place, so each is read through this.
    struct Target {
        var metric: String
        var zone: Int?
        var min: Double?
        var max: Double?
    }

    static func target(_ payload: Components.Schemas.SessionTargetsView.workoutPayload.warmupPayload.targetPayload)
        -> Target
    { Target(metric: payload.metric, zone: payload.zone, min: payload.min, max: payload.max) }

    static func target(_ payload: Components.Schemas.SessionTargetsView.workoutPayload.cooldownPayload.targetPayload)
        -> Target
    { Target(metric: payload.metric, zone: payload.zone, min: payload.min, max: payload.max) }

    static func target(
        _ payload: Components.Schemas.SessionTargetsView.workoutPayload.blocksPayloadPayload.stepsPayloadPayload
            .targetPayload
    ) -> Target { Target(metric: payload.metric, zone: payload.zone, min: payload.min, max: payload.max) }

    static func step(durationS: Double?, distanceM: Double?, target: Target?) -> PlannedWorkout.Step {
        PlannedWorkout.Step(goal: goal(durationS: durationS, distanceM: distanceM), alert: target.flatMap(alert))
    }

    /// The step target as an alert; nil for a metric this build doesn't know or a malformed range.
    static func alert(_ target: Target) -> PlannedWorkout.Alert? {
        if target.metric == "heart_rate_zone" { return target.zone.map { .heartRateZone($0) } }
        guard let min = target.min, let max = target.max, min <= max else { return nil }
        switch target.metric {
        case "heart_rate": return .heartRate(min...max)
        case "speed": return .speed(min...max)
        case "cadence": return .cadence(min...max)
        case "power": return .power(min...max)
        default: return nil
        }
    }
}
