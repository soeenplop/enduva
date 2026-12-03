import EnduvaAPIClient
import Foundation
import Observation

public typealias ProfileGoal = Components.Schemas.ProfileGoal
public typealias ProfileSex = Components.Schemas.MeUpdate.sexPayload
public typealias ProfileUpdate = Components.Schemas.MeUpdate

/// The steps of onboarding, in order; every step can be skipped.
public enum OnboardingStep: Equatable, Sendable, CaseIterable {
    /// One screen for the consents (owner decision 2026-12-03): each purpose with its own toggle, "Allow all" and
    /// "Continue with selection". The HealthKit OS dialog follows the health-data grant.
    case consents
    /// Birth date, sex, height (only with the health-data consent) and goals.
    case body
}

/// The answers of onboarding (task 0.13a), turned into one `PATCH /v1/me`.
@MainActor @Observable
public final class OnboardingModel {
    public var birthDate: Date?
    public var sex: ProfileSex?
    public var heightCm: Double?
    public var goals: Set<ProfileGoal> = []

    public init(profile: Profile? = nil) {
        guard let profile else { return }
        birthDate = profile.birthDate.flatMap(Self.date)
        sex = profile.sex.flatMap { .init(rawValue: $0.rawValue) }
        heightCm = profile.heightCm
        goals = Set(profile.goals)
    }

    /// The update that finishes onboarding. Height is health data and is sent only with the health-data consent;
    /// empty answers are left out, so they don't clear anything.
    public func update(healthDataGranted: Bool) -> ProfileUpdate {
        ProfileUpdate(
            birthDate: birthDate.map(Self.string),
            sex: sex,
            heightCm: healthDataGranted ? heightCm : nil,
            goals: ProfileGoal.allCases.filter(goals.contains),
            onboardingCompleted: true)
    }

    /// The update for "skip": onboarding is done, nothing else changes.
    public static let skip = ProfileUpdate(onboardingCompleted: true)

    /// The API's dates are Gregorian, whatever calendar the device shows (the picker stays localized).
    private static var gregorian: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        return calendar
    }

    /// A birth date as the calendar date the user picked, `YYYY-MM-DD`, without a time zone shift.
    static func string(_ date: Date) -> String {
        let parts = gregorian.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    static func date(_ value: String) -> Date? {
        let parts = value.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return gregorian.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }
}

/// Which onboarding step is shown, and what may happen while consents are being written. While that runs, nothing
/// else can move on or finish: a later answer would otherwise contradict what the user saw (a finish sending height
/// while a health-data withdrawal is pending).
@MainActor @Observable
public final class OnboardingFlow {
    public let consents: ConsentsModel
    public let answers: OnboardingModel
    public let setup: ConsentSetupModel
    public private(set) var step = OnboardingStep.consents

    /// `connectHealth` asks for the HealthKit permission and starts the import; it runs only after the health-data
    /// grant succeeded.
    public init(
        consents: ConsentsModel, answers: OnboardingModel, connectHealth: @escaping @MainActor () async -> Void = {}
    ) {
        self.consents = consents
        self.answers = answers
        setup = ConsentSetupModel(store: consents, connectHealth: connectHealth)
    }

    public var steps: [OnboardingStep] { OnboardingStep.allCases }

    /// Consents are being written, or a health-data grant or withdrawal is on its way.
    public var deciding: Bool { setup.working || consents.pending.contains(.health_data) }

    public func show(_ step: OnboardingStep) {
        guard !deciding else { return }
        self.step = step
    }

    public func next() {
        guard !deciding, let index = steps.firstIndex(of: step), index + 1 < steps.count else { return }
        step = steps[index + 1]
    }

    /// "Allow all": gives every consent, then moves on if all of them were given.
    public func allowAll() async {
        guard !deciding else { return }
        if await setup.allowAll() { moveOnFromConsents() }
    }

    /// "Continue with selection": writes the toggles, then moves on if every write succeeded.
    public func continueWithSelection() async {
        guard !deciding else { return }
        if await setup.continueWithSelection() { moveOnFromConsents() }
    }

    private func moveOnFromConsents() {
        if step == .consents { next() }
    }

    /// The update that finishes onboarding, or nil while consents are being written.
    public var finish: ProfileUpdate? {
        deciding ? nil : answers.update(healthDataGranted: consents.isGranted(.health_data))
    }
}
