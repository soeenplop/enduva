import EnduvaAPIClient
import Foundation
import Observation

/// One of this app's workouts in the Workout app's schedule.
public struct ScheduledWorkoutEntry: Equatable, Sendable {
    public var id: UUID
    public var day: String
    /// Done on the Watch; left alone for `WorkoutScheduleModel.keepCompletedDays`, then removed.
    public var isComplete: Bool

    public init(id: UUID, day: String, isComplete: Bool = false) {
        self.id = id
        self.day = day
        self.isComplete = isComplete
    }
}

/// Reads the plans API's sessions from `from` to `to` (inclusive) on the current session.
public typealias PlannedSessionsFetch = (_ from: String, _ to: String) async throws -> [Components.Schemas
    .PlannedSession]

public enum WorkoutScheduleAuthorization: Equatable, Sendable {
    case notDetermined
    /// Denied or restricted.
    case denied
    case authorized
}

/// The Workout app's schedule (WorkoutKit's `WorkoutScheduler` in the app, a mock in tests).
@MainActor public protocol WorkoutScheduling: AnyObject {
    /// This device can schedule workouts.
    var isSupported: Bool { get }
    /// Most workouts one app may have scheduled.
    var maxCount: Int { get }
    func authorization() async -> WorkoutScheduleAuthorization
    func requestAuthorization() async -> WorkoutScheduleAuthorization
    /// The Workout app takes this workout's activity, goals and alerts.
    func supports(_ workout: PlannedWorkout) -> Bool
    func scheduled() async -> [ScheduledWorkoutEntry]
    func schedule(_ workout: PlannedWorkout) async
    func remove(id: UUID) async
    func removeAll() async
}

/// Sends the next planned endurance sessions to the Workout app on the Apple Watch (task 4.4) and keeps them in step
/// with the plan: a moved or changed session is scheduled again, a skipped or done one, one of an archived plan or one
/// past the window is removed, and one done on the Watch a few days later. Off by default, per account; sign-out and an
/// account switch remove what it scheduled, also when they happen while a sync is writing to the schedule.
/// The planned session's id is the WorkoutKit plan's id, and what was sent is kept, so a sync is idempotent.
@MainActor @Observable public final class WorkoutScheduleModel {
    public enum Status: Equatable, Sendable {
        case off
        /// This device can't schedule workouts (no Apple Watch support).
        case unsupported
        /// The user didn't allow scheduling workouts.
        case denied
        /// On, not synced yet.
        case waiting
        /// `scheduled` workouts are in the Workout app, not counting completed ones; `unsupported` open sessions have a
        /// sport or goal it doesn't take.
        case synced(scheduled: Int, unsupported: Int)
        /// The plan couldn't be read; the next sync tries again.
        case failed
    }

    /// Days from today the schedule covers, today included.
    public static let windowDays = 14
    /// Days a workout completed on the Watch stays in the schedule; older ones are removed so they don't take up slots.
    public static let keepCompletedDays = 3

    public private(set) var status = Status.off
    /// The bound account sends its plan to the Watch.
    public private(set) var isEnabled = false
    /// The bound account; nil while signed out.
    public private(set) var account: UUID?
    @ObservationIgnored private let scheduler: any WorkoutScheduling
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let today: () -> String
    @ObservationIgnored private var syncing = false
    @ObservationIgnored private var syncAgain = false

    private enum Key {
        static let enabledAccount = "workoutSchedule.enabledAccount"
        static let owner = "workoutSchedule.owner"
        static let sent = "workoutSchedule.sent"
    }

    public init(
        scheduler: any WorkoutScheduling, defaults: UserDefaults = .standard,
        today: @escaping () -> String = { PlanDays.localDay(.now, calendar: .current) }
    ) {
        self.scheduler = scheduler
        self.defaults = defaults
        self.today = today
    }

    public var isSupported: Bool { scheduler.isSupported }

    /// Binds `account` (nil: signed out). Another account's scheduled workouts are removed.
    public func bind(account: UUID?) async {
        self.account = account
        isEnabled = account != nil && defaults.string(forKey: Key.enabledAccount) == account?.uuidString
        status = isEnabled ? (isSupported ? .waiting : .unsupported) : .off
        if let owner, owner != account { await removeAll() }
    }

    /// Removes every workout this app scheduled, e.g. on sign-out.
    public func clear() async {
        account = nil
        isEnabled = false
        status = .off
        await removeAll()
    }

    /// Turns sending on (asking for permission) or off (removing what was sent), then syncs.
    public func setEnabled(
        _ enabled: Bool, sessions: @escaping PlannedSessionsFetch
    ) async {
        guard let account else { return }
        isEnabled = enabled
        if enabled {
            defaults.set(account.uuidString, forKey: Key.enabledAccount)
            guard isSupported else {
                status = .unsupported
                return
            }
            if await scheduler.authorization() == .notDetermined { _ = await scheduler.requestAuthorization() }
            await sync(sessions: sessions)
        } else {
            defaults.removeObject(forKey: Key.enabledAccount)
            status = .off
            await removeAll()
        }
    }

    /// Brings the Workout app's schedule in line with the plan's next `windowDays` days. A sync asked for while one runs
    /// runs again after it.
    public func sync(sessions: @escaping PlannedSessionsFetch) async {
        guard !syncing else {
            syncAgain = true
            return
        }
        syncing = true
        defer { syncing = false }
        repeat {
            syncAgain = false
            await syncOnce(sessions: sessions)
        } while syncAgain
    }

    private func syncOnce(sessions: PlannedSessionsFetch) async {
        guard let account, isEnabled else {
            if owner != nil { await removeAll() }
            return
        }
        guard isSupported else {
            status = .unsupported
            return
        }
        guard await scheduler.authorization() == .authorized else {
            status = .denied
            return
        }
        let from = today()
        let selection: PlannedWorkoutSelection
        do {
            selection = PlannedWorkoutMapping.select(
                try await sessions(from, PlanDays.add(Self.windowDays - 1, to: from)))
        } catch {
            if !(error is CancellationError) { status = .failed }
            return
        }
        // The account may have changed or sending been turned off while the plan was read.
        guard self.account == account, isEnabled else { return }
        if let owner, owner != account { await removeAll() }
        let supported = selection.workouts.filter { scheduler.supports($0) }
        let (sent, scheduled) = await Self.reconcile(
            candidates: supported, sent: self.sent, pruneBefore: PlanDays.add(-Self.keepCompletedDays, to: from),
            scheduler: scheduler)
        // Sign-out, an account switch or turning sending off while the schedule was written removed the workouts
        // before this sync added the rest; remove those too.
        guard self.account == account, isEnabled else {
            await scheduler.removeAll()
            owner = nil
            self.sent = [:]
            return
        }
        self.owner = account
        self.sent = sent
        status = .synced(
            scheduled: scheduled, unsupported: selection.unsupported + selection.workouts.count - supported.count)
    }

    /// Removes the scheduled workouts that aren't wanted or changed since they were sent, and schedules the wanted ones
    /// that aren't there (again). Completed ones stay until their day is before `pruneBefore`; the ones kept take up
    /// slots of `maxCount` but aren't scheduled again. Returns what is sent now and how many open workouts that is.
    static func reconcile(
        candidates: [PlannedWorkout], sent: [UUID: PlannedWorkout], pruneBefore: String,
        scheduler: any WorkoutScheduling
    ) async -> (sent: [UUID: PlannedWorkout], scheduled: Int) {
        let entries = await scheduler.scheduled()
        var completed = Set<UUID>()
        for entry in entries where entry.isComplete {
            if entry.day < pruneBefore {
                await scheduler.remove(id: entry.id)
            } else {
                completed.insert(entry.id)
            }
        }
        let open = candidates.filter { !completed.contains($0.id) }
        let wanted = Array(open.prefix(max(0, scheduler.maxCount - completed.count)))
        let byId = Dictionary(wanted.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var present = Set<UUID>()
        for entry in entries where !entry.isComplete {
            if let workout = byId[entry.id], sent[entry.id] == workout, entry.day == workout.day {
                present.insert(entry.id)
            } else {
                await scheduler.remove(id: entry.id)
            }
        }
        for workout in wanted where !present.contains(workout.id) {
            await scheduler.schedule(workout)
        }
        return (byId, wanted.count)
    }

    private func removeAll() async {
        if owner != nil || !sent.isEmpty { await scheduler.removeAll() }
        owner = nil
        sent = [:]
    }

    /// The account whose workouts are scheduled.
    private var owner: UUID? {
        get { defaults.string(forKey: Key.owner).flatMap(UUID.init(uuidString:)) }
        set { defaults.set(newValue?.uuidString, forKey: Key.owner) }
    }

    /// The workouts as they were sent, by id.
    private var sent: [UUID: PlannedWorkout] {
        get {
            guard let data = defaults.data(forKey: Key.sent),
                let workouts = try? JSONDecoder().decode([PlannedWorkout].self, from: data)
            else { return [:] }
            return Dictionary(workouts.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        }
        set { defaults.set(try? JSONEncoder().encode(Array(newValue.values)), forKey: Key.sent) }
    }
}
