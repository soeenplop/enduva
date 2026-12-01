import EnduvaAPIClient
import Foundation
import Observation

public typealias ProfileGoal = Components.Schemas.ProfileGoal
public typealias ProfileSex = Components.Schemas.MeUpdate.sexPayload
public typealias ProfileUpdate = Components.Schemas.MeUpdate

/// The steps of onboarding, in order. Each consent is its own step and its own decision; every step can be skipped.
public enum OnboardingStep: Equatable, Sendable {
    /// The GDPR health-data consent (Art. 9(2)(a)).
    case healthData
    /// Birth date, sex, height (only with the health-data consent) and goals.
    case body
    /// The iOS HealthKit permission, an OS-level decision. Only after the health-data consent, and only once HealthKit
    /// import exists (task 1.3a): the system dialog is asked for when the app actually reads Health data.
    case healthKit
    /// The optional AI consents.
    case ai
}

/// The answers of onboarding (task 0.13a), turned into one `PATCH /v1/me`.
@MainActor @Observable
public final class OnboardingModel {
    public var birthDate: Date?
    public var sex: ProfileSex?
    public var heightCm: Double?
    public var goals: Set<ProfileGoal> = []

    /// Whether the app can ask for the HealthKit permission yet (task 1.3a).
    public let healthKitAvailable: Bool

    public init(profile: Profile? = nil, healthKitAvailable: Bool = false) {
        self.healthKitAvailable = healthKitAvailable
        guard let profile else { return }
        birthDate = profile.birthDate.flatMap(Self.date)
        sex = profile.sex.flatMap { .init(rawValue: $0.rawValue) }
        heightCm = profile.heightCm
        goals = Set(profile.goals)
    }

    /// The steps for the current consent: HealthKit only after the health-data consent.
    public func steps(healthDataGranted: Bool) -> [OnboardingStep] {
        [.healthData, .body] + (healthDataGranted && healthKitAvailable ? [.healthKit] : []) + [.ai]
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

/// Which onboarding step is shown, and what may happen while the health-data decision is on its way. While that
/// request runs, nothing else can move on, decline or finish: a later answer would otherwise contradict what the user
/// saw (a grant landing after "Decline", or a finish sending height while a withdrawal is pending).
@MainActor @Observable
public final class OnboardingFlow {
    public let consents: ConsentsModel
    public let answers: OnboardingModel
    private var current = OnboardingStep.healthData

    public init(consents: ConsentsModel, answers: OnboardingModel) {
        self.consents = consents
        self.answers = answers
    }

    public var steps: [OnboardingStep] { answers.steps(healthDataGranted: consents.isGranted(.health_data)) }

    /// The shown step; the first one if the shown step went away (HealthKit after a withdrawal).
    public var step: OnboardingStep { steps.contains(current) ? current : steps[0] }

    /// A health-data grant or withdrawal is on its way.
    public var deciding: Bool { consents.pending.contains(.health_data) }

    public func show(_ step: OnboardingStep) {
        guard !deciding, steps.contains(step) else { return }
        current = step
    }

    /// The next step, also for "Decline" on the health-data step.
    public func next() {
        guard !deciding, let index = steps.firstIndex(of: step), index + 1 < steps.count else { return }
        current = steps[index + 1]
    }

    /// Gives the health-data consent and moves on once it is given, if the health-data step is still shown.
    public func grantHealthData() async {
        guard !deciding else { return }
        await consents.set(.health_data, granted: true)
        if consents.isGranted(.health_data) && step == .healthData { next() }
    }

    public func withdrawHealthData() async {
        guard !deciding else { return }
        await consents.set(.health_data, granted: false)
    }

    /// The update that finishes onboarding, or nil while the health-data decision is pending.
    public var finish: ProfileUpdate? {
        deciding ? nil : answers.update(healthDataGranted: consents.isGranted(.health_data))
    }
}
