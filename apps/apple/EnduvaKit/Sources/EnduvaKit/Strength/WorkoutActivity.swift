import Foundation

#if canImport(ActivityKit)
    import ActivityKit
#endif

/// The Live Activity of a running strength workout (task 2.7): what the app shares with the widget extension, which
/// shows it on the Lock Screen and in the Dynamic Island.
public struct WorkoutActivityAttributes: Sendable, Codable, Hashable {
    public let workoutId: UUID
    public let title: String
    public let startedAt: Date

    public init(workoutId: UUID, title: String, startedAt: Date) {
        self.workoutId = workoutId
        self.title = title
        self.startedAt = startedAt
    }

    /// What changes while the workout runs.
    public struct ContentState: Sendable, Codable, Hashable {
        /// The current exercise's name; nil when unknown (the widget says "Exercise") or the workout has none.
        public var exercise: String?
        /// The current set's number (1-based) and the exercise's set count; nil when every set is done.
        public var set: Int?
        public var setCount: Int
        public var completedSets: Int
        /// When the running rest ends; nil without one.
        public var restEnds: Date?

        public init(exercise: String?, set: Int?, setCount: Int, completedSets: Int, restEnds: Date?) {
            self.exercise = exercise
            self.set = set
            self.setCount = setCount
            self.completedSets = completedSets
            self.restEnds = restEnds
        }
    }
}

#if canImport(ActivityKit) && os(iOS)
    extension WorkoutActivityAttributes: ActivityAttributes {}
#endif

/// A workout's Live Activity content: its attributes and the current state.
public struct WorkoutActivityContent: Sendable, Equatable {
    public let attributes: WorkoutActivityAttributes
    public let state: WorkoutActivityAttributes.ContentState

    /// The current exercise is the first one with a set not checked off, else the last one; the current set is its
    /// first open set. A rest that already ended counts as none.
    public init(_ workout: LoggedWorkout, names: [UUID: String], restEnds: Date?, now: Date = Date()) {
        attributes = WorkoutActivityAttributes(
            workoutId: workout.id, title: workout.workout.title, startedAt: workout.workout.startedAt)
        let current = workout.exercises.first { $0.sets.contains { !$0.isCompleted } } ?? workout.exercises.last
        let open = current?.sets.firstIndex { !$0.isCompleted }
        state = WorkoutActivityAttributes.ContentState(
            exercise: current?.exerciseId.flatMap { names[$0] },
            set: open.map { $0 + 1 },
            setCount: current?.sets.count ?? 0,
            completedSets: workout.sets.filter(\.isCompleted).count,
            restEnds: restEnds.flatMap { $0 > now ? $0 : nil })
    }
}
