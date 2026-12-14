import EnduvaAPIClient
import Foundation

/// One local day's all-day active energy as Apple Health totals it (#496).
public struct HealthActiveEnergyDay: Sendable, Equatable {
    /// `YYYY-MM-DD` in the device's time zone.
    public var date: String
    public var kcal: Double
    public var restingKcal: Double?

    public init(date: String, kcal: Double, restingKcal: Double? = nil) {
        self.date = date
        self.kcal = kcal
        self.restingKcal = restingKcal
    }
}

/// One local day's bounds: midnight to the next midnight in the user's time zone, so 23 or 25 hours across a DST
/// change.
public struct HealthActiveEnergyRange: Sendable, Equatable {
    /// `YYYY-MM-DD` in that time zone.
    public var date: String
    public var start: Date
    public var end: Date
}

/// Reads Apple Health's active energy. A protocol, so tests can answer without HealthKit.
public protocol HealthActiveEnergyStoring: Sendable {
    /// Completed local day only. Missing hourly coverage returns nil.
    func restingEnergy(from start: Date, to end: Date) async throws -> Double?
    /// The active energy between `start` and `end`, Enduva's own samples excluded; nil without samples, so a day
    /// without data stays one.
    func activeEnergy(from start: Date, to end: Date) async throws -> Double?
}

/// Sends daily totals to the API. A protocol, so tests can answer without a server.
public protocol ActiveEnergyUploading: Sendable {
    /// `PUT /v1/nutrition/active-energy`; false when it didn't go through.
    func upload(_ days: [HealthActiveEnergyDay]) async -> Bool
}

/// `ActiveEnergyUploading` over the API.
public struct APIActiveEnergyUploader: ActiveEnergyUploading {
    private let client: Client

    public init(client: Client) { self.client = client }

    public func upload(_ days: [HealthActiveEnergyDay]) async -> Bool {
        let body = Components.Schemas.DailyActiveEnergyUpload(
            days: days.map { .init(date: $0.date, kcal: $0.kcal, restingKcal: $0.restingKcal) })
        guard case .noContent = try? await client.putDailyActiveEnergy(body: .json(body)) else { return false }
        return true
    }
}

/// Sends the all-day active energy of today and the days before to the API (#496), so a goal that measures activity
/// energy gets its target from it. Today's value is the running total, so each run sends it again when it grew.
/// Gated like `HealthNutritionSync`: the health-data consent, Health access and a live session, checked before reading
/// and again before sending. Runs one at a time, so an older read can't overwrite a newer total on the server.
public actor HealthActiveEnergySync {
    /// Today and the 6 days before: the longest averaging window.
    static let days = 7
    /// The API's upper bound of a day.
    static let maxKcal = 20000.0

    private let store: any HealthActiveEnergyStoring
    private let uploader: any ActiveEnergyUploading
    private let isAllowed: @Sendable () async -> Bool
    private let now: @Sendable () -> Date
    private let timeZone: @Sendable () -> TimeZone
    /// What the API has from this launch, by day, so an unchanged day isn't sent again.
    private var sent: [String: HealthActiveEnergyDay] = [:]
    /// The last pass queued or running; the next one starts after it.
    private var tail: Task<Int?, Never>?
    /// Runs called and not yet finished, so tests can tell when a run is queued.
    private(set) var pendingRuns = 0

    public init(
        store: any HealthActiveEnergyStoring, uploader: any ActiveEnergyUploading,
        isAllowed: @escaping @Sendable () async -> Bool, now: @escaping @Sendable () -> Date = Date.init,
        timeZone: @escaping @Sendable () -> TimeZone = { .current }
    ) {
        self.store = store
        self.uploader = uploader
        self.isAllowed = isAllowed
        self.now = now
        self.timeZone = timeZone
    }

    /// The local days from `days − 1` days before `now` to today, oldest first; today ends at `now`. The bounds are
    /// civil midnights in `timeZone`.
    static func ranges(endingAt now: Date, days: Int, timeZone: TimeZone) -> [HealthActiveEnergyRange] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let today = calendar.startOfDay(for: now)
        return (0..<days).reversed().compactMap { back in
            guard let start = calendar.date(byAdding: .day, value: -back, to: today),
                let next = calendar.date(byAdding: .day, value: 1, to: start)
            else { return nil }
            return HealthActiveEnergyRange(
                date: DiaryMath.day(start, timeZone: timeZone), start: start, end: min(next, now))
        }
    }

    /// Reads the window's days and sends those that changed, after any pass still running. Returns how many were
    /// sent; nil when it isn't allowed.
    @discardableResult
    public func run() async -> Int? {
        pendingRuns += 1
        defer { pendingRuns -= 1 }
        let previous = tail
        let next = Task {
            _ = await previous?.value
            return await self.pass()
        }
        tail = next
        return await next.value
    }

    private func pass() async -> Int? {
        guard await isAllowed() else { return nil }
        var read: [HealthActiveEnergyDay] = []
        let ranges = Self.ranges(endingAt: now(), days: Self.days + 1, timeZone: timeZone())
        for range in ranges {
            var resting: Double?
            if range.date != ranges.last?.date,
                let value = try? await store.restingEnergy(from: range.start, to: range.end),
                (1...Self.maxKcal).contains(value)
            {
                resting = value.rounded()
            }
            // The extra day only belongs to the resting window.
            if range.date == ranges.first?.date && resting == nil { continue }
            guard let kcal = try? await store.activeEnergy(from: range.start, to: range.end) else { continue }
            read.append(
                HealthActiveEnergyDay(
                    date: range.date, kcal: min(max(kcal, 0), Self.maxKcal).rounded(), restingKcal: resting))
        }
        let changed = read.filter { sent[$0.date] != $0 }
        // Consent or the session may have changed while Health was read.
        guard !changed.isEmpty, await isAllowed(), await uploader.upload(changed) else { return 0 }
        for day in changed { sent[day.date] = day }
        return changed.count
    }
}
