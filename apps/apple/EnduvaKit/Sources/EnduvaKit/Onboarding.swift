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
