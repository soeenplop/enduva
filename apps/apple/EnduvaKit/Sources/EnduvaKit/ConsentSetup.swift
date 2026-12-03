import Observation

/// What the consent screen needs of the user's consents (`ConsentsModel`; a fake in tests and the UI-test fixture).
@MainActor
public protocol ConsentStore: AnyObject {
    func isGranted(_ purpose: ConsentPurpose) -> Bool
    func isKnown(_ purpose: ConsentPurpose) -> Bool
    func set(_ purpose: ConsentPurpose, granted: Bool) async
}

extension ConsentsModel: ConsentStore {}

/// The one consent screen (owner decision 2026-12-03): each purpose with its own toggle, "Allow all" and "Continue with
/// selection". Each purpose is still its own record, written one request at a time. Apple Health is connected (the
/// HealthKit OS dialog, then the import) only after the health-data grant succeeded.
@MainActor @Observable
public final class ConsentSetupModel {
    /// The purposes in the order shown and written: health data first, so HealthKit can follow its grant.
    public static let purposes: [ConsentPurpose] = [.health_data, .ai_coach, .ai_nutrition]

    /// A run is writing consents or connecting Apple Health.
    public private(set) var working = false
    /// The purposes whose change failed in the last run; their state is shown as the server has it.
    public private(set) var failed: Set<ConsentPurpose> = []

    /// The user's toggles; a purpose without one shows its current grant.
    private var choices: [ConsentPurpose: Bool] = [:]
    private let store: any ConsentStore
    private let connectHealth: @MainActor () async -> Void

    public init(store: any ConsentStore, connectHealth: @escaping @MainActor () async -> Void) {
        self.store = store
        self.connectHealth = connectHealth
    }

    public func isSelected(_ purpose: ConsentPurpose) -> Bool { choices[purpose] ?? store.isGranted(purpose) }

    public func select(_ purpose: ConsentPurpose, _ selected: Bool) { choices[purpose] = selected }

    /// Turns every toggle on and gives all three consents. True if every grant succeeded.
    @discardableResult
    public func allowAll() async -> Bool {
        for purpose in Self.purposes { choices[purpose] = true }
        return await apply(Self.purposes)
    }

    /// Writes the toggles as they are: grants the selected purposes and withdraws deselected ones that are given.
    @discardableResult
    public func continueWithSelection() async -> Bool { await apply(Self.purposes) }

    /// "Connect Apple Health": gives the health-data consent if it is missing, then connects.
    @discardableResult
    public func connectAppleHealth() async -> Bool {
        choices[.health_data] = true
        return await apply([.health_data])
    }

    /// Writes each purpose whose toggle differs from its grant, then connects Apple Health if health data is selected
    /// and given. True if every write succeeded; a failed write is in `failed` and never counts as done.
    private func apply(_ purposes: [ConsentPurpose]) async -> Bool {
        guard !working else { return false }
        working = true
        defer { working = false }
        failed = []
        for purpose in purposes {
            let wanted = isSelected(purpose)
            guard store.isGranted(purpose) != wanted else { continue }
            await store.set(purpose, granted: wanted)
            if !store.isKnown(purpose) || store.isGranted(purpose) != wanted { failed.insert(purpose) }
        }
        if purposes.contains(.health_data), isSelected(.health_data), store.isGranted(.health_data) {
            await connectHealth()
        }
        return failed.isEmpty
    }
}
