import Foundation

/// Today's nutrition for the Home and Lock Screen widgets (task 3.10): what was eaten and drunk, and the day's targets.
/// The app writes it to the App Group container whenever the diary or the targets change; the widget only reads it, so
/// it needs no network, sign-in or sync store.
public struct NutritionWidgetSnapshot: Codable, Equatable, Sendable {
    /// The day's macro and energy targets, from the API's `DailyNutritionTarget`.
    public struct Targets: Codable, Equatable, Sendable {
        public var kcal: Int
        public var proteinG: Int
        public var carbsG: Int
        public var fatG: Int

        public init(kcal: Int, proteinG: Int, carbsG: Int, fatG: Int) {
            (self.kcal, self.proteinG, self.carbsG, self.fatG) = (kcal, proteinG, carbsG, fatG)
        }

        public init(_ target: DailyNutritionTarget) {
            self.init(kcal: target.totalKcal, proteinG: target.proteinG, carbsG: target.carbsG, fatG: target.fatG)
        }
    }

    /// The link the widgets open: the app's diary on today.
    public static let diaryURL = URL(string: "enduva-widget://nutrition")!

    /// There is no water target yet (no API field): a flat 2 l, the common guidance for drinking water.
    public static let defaultWaterTargetMl = 2_000.0

    /// The account it belongs to, so a write of another account is refused (`NutritionWidgetPublisher`).
    public var account: UUID
    /// The local day, `YYYY-MM-DD`.
    public var date: String
    public var kcal: Double
    public var proteinG: Double
    public var carbsG: Double
    public var fatG: Double
    public var waterMl: Double
    /// Nil while the targets are unknown (offline, or a profile value missing).
    public var targets: Targets?
    public var waterTargetMl: Double

    public init(
        account: UUID, date: String, kcal: Double, proteinG: Double, carbsG: Double, fatG: Double, waterMl: Double,
        targets: Targets?, waterTargetMl: Double = Self.defaultWaterTargetMl
    ) {
        self.account = account
        self.date = date
        (self.kcal, self.proteinG, self.carbsG, self.fatG, self.waterMl) = (kcal, proteinG, carbsG, fatG, waterMl)
        self.targets = targets
        self.waterTargetMl = waterTargetMl
    }

    /// The diary's day for `account`, with the targets if they are known.
    public init(account: UUID, day: DiaryDay, target: DailyNutritionTarget?) {
        let totals = day.totals
        self.init(
            account: account, date: day.date, kcal: totals.energyKcal ?? 0, proteinG: totals.protein ?? 0,
            carbsG: totals.carbohydrate ?? 0, fatG: totals.fat ?? 0, waterMl: day.waterMl,
            targets: target.map(Targets.init))
    }

    /// The kcal left of the target (negative when over it); nil without targets.
    public var remainingKcal: Int? { targets.map { $0.kcal - Int(kcal.rounded()) } }
}

/// The snapshot file in the App Group container that the app and the widget extension share.
public struct NutritionWidgetStore: Sendable {
    /// Registered for `de.enduva.app` and `de.enduva.app.widgets` (Config/*.entitlements).
    public static let appGroup = "group.de.enduva.app"

    let file: URL?

    /// `file` nil (no App Group container, e.g. an unsigned build) reads nothing and writes nowhere.
    public init(file: URL?) { self.file = file }

    /// The store in the App Group container.
    public static var shared: NutritionWidgetStore {
        NutritionWidgetStore(
            file: FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
                .appending(path: "nutrition-widget.json"))
    }

    public func read() -> NutritionWidgetSnapshot? {
        guard let file, let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(NutritionWidgetSnapshot.self, from: data)
    }

    /// Readable once the device was unlocked after a restart, so Lock Screen widgets can show it.
    public func write(_ snapshot: NutritionWidgetSnapshot) throws {
        guard let file else { return }
        try JSONEncoder().encode(snapshot)
            .write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    public func clear() {
        guard let file else { return }
        try? FileManager.default.removeItem(at: file)
    }
}

/// The app's side of the widgets: writes the signed-in account's snapshot and reloads the widgets' timelines. Bound to
/// one account at a time; sign-out and account switch clear it, and a late write of an unbound account is dropped, so
/// the widgets never show another account's data.
@MainActor
public final class NutritionWidgetPublisher {
    private let store: NutritionWidgetStore
    private let reload: @MainActor () -> Void
    private var account: UUID?

    public init(store: NutritionWidgetStore, reload: @escaping @MainActor () -> Void) {
        self.store = store
        self.reload = reload
    }

    /// Accepts writes for `account` from now on; a snapshot of another account is removed.
    public func bind(account: UUID) {
        guard self.account != account else { return }
        self.account = account
        if let stored = store.read(), stored.account != account {
            store.clear()
            reload()
        }
    }

    /// Runs when `account` is about to open (nil: none), before any setup that may fail. On a change of account it
    /// refuses writes until the next `bind` and removes a snapshot of any other account; the opening account's own
    /// snapshot stays, so a cold launch offline keeps its totals and targets.
    public func prepare(for account: UUID?) {
        guard account != self.account else { return }
        self.account = nil
        if let stored = store.read(), stored.account != account {
            store.clear()
            reload()
        }
    }

    /// Removes the snapshot and refuses writes until the next `bind` (sign-out).
    public func clear() {
        account = nil
        store.clear()
        reload()
    }

    /// Publishes today as `diary`'s store has it, never a screen's half-loaded day, so backgrounding the app before
    /// the diary loaded keeps the real totals. A failed read writes nothing. `target` is what the API answered for
    /// today; `targetsKnown` false (offline, a failed or no read) keeps the targets stored for the day.
    public func publish(today diary: Diary, target: DailyNutritionTarget?, targetsKnown: Bool) async {
        guard let day = try? await diary.day(diary.today) else { return }
        publish(NutritionWidgetSnapshot(account: diary.account, day: day, target: target), targetsKnown: targetsKnown)
    }

    /// Writes `snapshot` if it belongs to the bound account and differs from the stored one. Its targets replace the
    /// stored ones when `targetsKnown`, so an answer without a target (a profile value missing) clears them; otherwise
    /// the targets stored for the same day are kept.
    public func publish(_ snapshot: NutritionWidgetSnapshot, targetsKnown: Bool) {
        guard snapshot.account == account else { return }
        var snapshot = snapshot
        let stored = store.read()
        if !targetsKnown, let stored, stored.account == snapshot.account, stored.date == snapshot.date {
            snapshot.targets = stored.targets
        }
        guard snapshot != stored, (try? store.write(snapshot)) != nil else { return }
        reload()
    }
}

/// What the widget shows when: the snapshot while it is of the current day, and from the next local midnight nothing
/// until the app writes the new day.
public enum NutritionWidgetTimeline {
    public struct Entry: Equatable, Sendable {
        public let date: Date
        /// Nil: nothing logged yet today, as far as the widget knows.
        public let snapshot: NutritionWidgetSnapshot?
    }

    /// The entry for `now` and one at the next local midnight.
    public static func entries(
        _ snapshot: NutritionWidgetSnapshot?, now: Date, timeZone: TimeZone = .current
    ) -> [Entry] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let today = DiaryMath.day(now, timeZone: timeZone)
        let midnight = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) ?? now
        return [
            Entry(date: now, snapshot: snapshot?.date == today ? snapshot : nil),
            Entry(date: midnight, snapshot: nil),
        ]
    }
}
