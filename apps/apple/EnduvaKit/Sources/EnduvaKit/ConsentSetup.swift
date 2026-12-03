import Foundation
import Observation

/// What the consent screen needs of the user's consents (`ConsentsModel`; a fake in tests and the UI-test fixture).
@MainActor
public protocol ConsentStore: AnyObject {
    func isGranted(_ purpose: ConsentPurpose) -> Bool
    func isKnown(_ purpose: ConsentPurpose) -> Bool
    func set(_ purpose: ConsentPurpose, granted: Bool) async
    /// The signed-in session the writes go to; nil when signed out.
    var activeSession: UUID? { get }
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

    /// Writes each purpose whose toggle differs from its grant, or that the user toggled while its state is unknown (a
    /// failed write may have reached the server), then connects Apple Health if health data is selected and given. True if every write succeeded; a failed write is in `failed` and never counts
    /// as done. The whole run belongs to the session it started in: if that session ends or changes, it stops.
    private func apply(_ purposes: [ConsentPurpose]) async -> Bool {
        guard !working, let session = store.activeSession else { return false }
        working = true
        defer { working = false }
        failed = []
        for purpose in purposes {
            let wanted = isSelected(purpose)
            guard needsWrite(purpose, wanted) else { continue }
            guard store.activeSession == session else { return false }
            await store.set(purpose, granted: wanted)
            if !matches(purpose, wanted) { failed.insert(purpose) }
        }
        guard store.activeSession == session else { return false }
        if purposes.contains(.health_data), isSelected(.health_data), matches(.health_data, true) {
            await connectHealth()
        }
        return failed.isEmpty
    }

    /// An untouched purpose of unknown state is left as it is; a toggled one is written until it is known to match.
    private func needsWrite(_ purpose: ConsentPurpose, _ wanted: Bool) -> Bool {
        store.isKnown(purpose) || choices[purpose] != nil ? !matches(purpose, wanted) : false
    }

    /// Whether the purpose is known to be in the wanted state; an unknown state never matches.
    private func matches(_ purpose: ConsentPurpose, _ wanted: Bool) -> Bool {
        store.isKnown(purpose) && store.isGranted(purpose) == wanted
    }
}
