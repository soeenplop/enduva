import EnduvaAPIClient
import Foundation

/// One local day's all-day active energy as Apple Health totals it (#496).
public struct HealthActiveEnergyDay: Sendable, Equatable {
    /// `YYYY-MM-DD` in the device's time zone.
    public var date: String
    public var kcal: Double

    public init(date: String, kcal: Double) {
        self.date = date
        self.kcal = kcal
    }
}

/// Reads Apple Health's active energy. A protocol, so tests can answer without HealthKit.
public protocol HealthActiveEnergyStoring: Sendable {
    /// The active energy per local day from `start` (a midnight in `timeZone`) to `end`, Enduva's own samples
    /// excluded. Days without samples are left out, so they stay days without data.
    func dailyActiveEnergy(from start: Date, to end: Date, timeZone: TimeZone) async throws -> [HealthActiveEnergyDay]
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
        let body = Components.Schemas.DailyActiveEnergyUpload(days: days.map { .init(date: $0.date, kcal: $0.kcal) })
        guard case .noContent = try? await client.putDailyActiveEnergy(body: .json(body)) else { return false }
        return true
    }
}

/// Sends the all-day active energy of today and the days before to the API (#496), so a goal that measures activity
/// energy gets its target from it. Today's value is the running total, so each run sends it again when it grew.
/// Gated like `HealthNutritionSync`: the health-data consent, Health access and a live session, checked before reading
/// and again before sending.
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
    private var sent: [String: Double] = [:]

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

    /// Reads the window's days and sends those that changed. Returns how many were sent; nil when it isn't allowed.
    @discardableResult
    public func run() async -> Int? {
        guard await isAllowed() else { return nil }
        let zone = timeZone()
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let end = now()
        guard let start = calendar.date(byAdding: .day, value: 1 - Self.days, to: calendar.startOfDay(for: end)),
            let read = try? await store.dailyActiveEnergy(from: start, to: end, timeZone: zone)
        else { return 0 }
        let changed = read.map {
            HealthActiveEnergyDay(date: $0.date, kcal: min(max($0.kcal, 0), Self.maxKcal).rounded())
        }
        .filter { sent[$0.date] != $0.kcal }
        // Consent or the session may have changed while Health was read.
        guard !changed.isEmpty, await isAllowed(), await uploader.upload(changed) else { return 0 }
        for day in changed { sent[day.date] = day.kcal }
        return changed.count
    }
}
