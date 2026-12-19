import Foundation
import Observation

/// The plan calendar screen (task 4.3): one week at a time, paged by week, with moving, skipping and unskipping a
/// session. A newer load replaces an older one's answer; an edit updates the session in place.
@MainActor @Observable public final class PlanCalendarModel {
    public enum State: Equatable, Sendable {
        case loading
        case loaded(PlanWeek)
        case failed
    }

    /// The requests on the current session.
    public struct Requests: Sendable {
        let week: @MainActor (_ from: String, _ to: String) async throws -> PlanWeek
        let update: @MainActor (UUID, PlanSessionChange) async throws -> PlannedSessionItem

        public init(
            week: @escaping @MainActor (_ from: String, _ to: String) async throws -> PlanWeek,
            update: @escaping @MainActor (UUID, PlanSessionChange) async throws -> PlannedSessionItem
        ) {
            self.week = week
            self.update = update
        }

        /// Binds every request to `session`, so a model kept alive across an account switch can't read or write
        /// under the next account.
        @MainActor public func bound(to session: UUID, isActive: @escaping @MainActor (UUID) -> Bool) -> Self {
            @MainActor func run<Value>(_ work: () async throws -> Value) async throws -> Value {
                guard isActive(session) else { throw CancellationError() }
                let value = try await work()
                guard isActive(session) else { throw CancellationError() }
                return value
            }
            let base = self
            return Self(
                week: { from, to in try await run { try await base.week(from, to) } },
                update: { id, change in try await run { try await base.update(id, change) } })
        }
    }

    /// The first day of the week on screen.
    public private(set) var monday: String
    /// The first day of today's week.
    public let currentMonday: String
    public private(set) var state = State.loading
    /// The session being changed; its actions are disabled meanwhile.
    public private(set) var changing: UUID?
    /// The last edit failed; cleared by the next one or a load.
    public private(set) var changeFailed = false
    @ObservationIgnored private let requests: Requests
    @ObservationIgnored private var loads = 0
    /// A load is in flight; its answer may predate an edit.
    @ObservationIgnored private var isLoading = false

    private let weekStart: Int
    /// Opens on the week of `day`, else on this week.
    public init(today: String, day: String? = nil, weekStart: Int = 1, requests: Requests) {
        self.weekStart = weekStart
        currentMonday = PlanDays.start(of: today, weekStart: weekStart)
        monday = PlanDays.start(of: day ?? today, weekStart: weekStart)
        self.requests = requests
    }

    /// The week's days with their sessions.
    public var days: [(day: String, sessions: [PlannedSessionItem])] {
        guard case .loaded(let week) = state else { return [] }
        return PlanDays.week(from: monday).map { day in (day, week.sessions.filter { $0.day == day }) }
    }

    /// Loads the week on screen; an answer to an older load is dropped.
    public func load() async {
        loads += 1
        let token = loads
        let monday = monday
        changeFailed = false
        isLoading = true
        if case .loaded = state {} else { state = .loading }
        do {
            let week = try await requests.week(monday, PlanDays.add(6, to: monday))
            guard token == loads else { return }
            isLoading = false
            state = .loaded(week)
        } catch {
            guard token == loads else { return }
            isLoading = false
            guard !(error is CancellationError) else { return }
            state = .failed
        }
    }

    /// Shows the week `weeks` weeks from the one on screen (negative goes back).
    public func page(by weeks: Int) async {
        monday = PlanDays.add(7 * weeks, to: monday)
        state = .loading
        await load()
    }

    /// Back to today's week.
    public func showCurrentWeek() async {
        guard monday != currentMonday else { return }
        monday = currentMonday
        state = .loading
        await load()
    }

    /// Shows the week of `day` with what is stored now, e.g. a plan just created.
    public func show(day: String) async {
        let week = PlanDays.start(of: day, weekStart: weekStart)
        if week != monday {
            monday = week
            state = .loading
        }
        await load()
    }

    /// Moves, skips or unskips the session; on success it shows the session as the server stored it. A load still in
    /// flight may have read the week before the edit was stored, so its answer is dropped and the week read again.
    public func apply(_ change: PlanSessionChange, to id: UUID) async {
        guard changing == nil else { return }
        changing = id
        changeFailed = false
        defer { changing = nil }
        do {
            let session = try await requests.update(id, change)
            let superseded = isLoading
            if superseded { loads += 1 }
            if case .loaded(var week) = state {
                week.sessions.removeAll { $0.id == id }
                if PlanDays.week(from: monday).contains(session.day) { week.sessions.append(session) }
                week.sessions.sort { ($0.day, $0.sortOrder) < ($1.day, $1.sortOrder) }
                state = .loaded(week)
            }
            if superseded { await load() }
        } catch {
            guard !(error is CancellationError) else { return }
            changeFailed = true
        }
    }
}
