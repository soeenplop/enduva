import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

@MainActor @Suite struct OnboardingModelTests {
    @Test func asksForHealthKitOnlyAfterTheHealthDataConsentAndOnceImportExists() {
        #expect(OnboardingModel().steps(healthDataGranted: true) == [.healthData, .body, .ai])
        let withImport = OnboardingModel(healthKitAvailable: true)
        #expect(withImport.steps(healthDataGranted: false) == [.healthData, .body, .ai])
        #expect(withImport.steps(healthDataGranted: true) == [.healthData, .body, .healthKit, .ai])
    }

    @Test func sendsTheHeightOnlyWithTheHealthDataConsent() {
        let model = OnboardingModel()
        model.heightCm = 181.5
        model.goals = [.strength, .endurance]
        model.sex = .female
        model.birthDate = Calendar.current.date(from: DateComponents(year: 1990, month: 4, day: 1))
        let withConsent = model.update(healthDataGranted: true)
        #expect(withConsent.heightCm == 181.5 && withConsent.birthDate == "1990-04-01" && withConsent.sex == .female)
        #expect(withConsent.goals == [.endurance, .strength] && withConsent.onboardingCompleted == true)
        #expect(model.update(healthDataGranted: false).heightCm == nil)
    }

    @Test func leavesEmptyAnswersOutAndSkippingOnlyFinishes() {
        let update = OnboardingModel().update(healthDataGranted: true)
        #expect(update.birthDate == nil && update.sex == nil && update.heightCm == nil && update.goals == [])
        #expect(OnboardingModel.skip == ProfileUpdate(onboardingCompleted: true))
    }

    @Test func startsFromTheProfile() throws {
        let json =
            #"{"id":"0b5f8f6e-6c1e-4b7a-9d6a-3d1f1f3b2c4a","displayName":null,"birthDate":"1990-04-01","sex":"male","#
            + #""heightCm":180,"goals":["weight_loss"],"locale":"de","timeZone":"Europe/Berlin","role":"user","#
            + #""onboardingCompletedAt":null,"version":1}"#
        let profile = try JSONDecoder().decode(Profile.self, from: Data(json.utf8))
        let model = OnboardingModel(profile: profile)
        #expect(model.sex == .male && model.heightCm == 180 && model.goals == [.weight_loss])
        #expect(model.birthDate.map(OnboardingModel.string) == "1990-04-01")
    }
}

/// In the serialized API suite: they share `APIStub`.
extension APIClientTests {
    private static func consent(_ purpose: String, granted: Bool) -> String {
        let version = granted ? #""2026-11-draft""# : "null"
        let at = granted ? #""2026-11-29T10:00:00.000Z""# : "null"
        return #"{"purpose":"\#(purpose)","granted":\#(granted),"consentVersion":\#(version),"#
            + #""grantedAt":\#(at),"currentVersion":"2026-11-draft"}"#
    }

    @Test func loadsEveryConsent() async {
        defer { URLProtocol.unregisterClass(APIStub.self) }
        let list = [Self.consent("health_data", granted: true), Self.consent("ai_coach", granted: false)]
        APIStub.answer = (200, #"{"consents":[\#(list.joined(separator: ","))]}"#)
        let consents = ConsentsModel(auth: model)
        await consents.load()
        #expect(consents.isGranted(.health_data) && !consents.isGranted(.ai_coach) && consents.failure == nil)
    }

    @Test func givesAndWithdrawsOnePurposeWithTheShownTextAndTheSource() async {
        defer { URLProtocol.unregisterClass(APIStub.self) }
        let consents = ConsentsModel(auth: model)
        APIStub.answer = (200, Self.consent("ai_nutrition", granted: true))
        await consents.set(.ai_nutrition, granted: true)
        #expect(APIStub.request?.method == "PUT" && APIStub.request?.path == "/v1/me/consents/ai_nutrition")
        #expect(APIStub.request?.body["consentVersion"] as? String == "2026-11-draft")
        #expect(APIStub.request?.body["source"] as? String == "ios" && consents.isGranted(.ai_nutrition))
        APIStub.answer = (200, Self.consent("ai_nutrition", granted: false))
        await consents.set(.ai_nutrition, granted: false)
        #expect(APIStub.request?.body["granted"] as? Bool == false && APIStub.request?.body["consentVersion"] == nil)
        #expect(!consents.isGranted(.ai_nutrition) && consents.pending.isEmpty)
    }

    @Test func aLoadThatOverlapsAChangeDoesNotUndoIt() async throws {
        defer {
            URLProtocol.unregisterClass(APIStub.self)
            APIStub.answers = [:]
            APIStub.getDelay = 0
        }
        let list = [Self.consent("health_data", granted: false), Self.consent("ai_coach", granted: false)]
        APIStub.answers = [
            "GET": (200, #"{"consents":[\#(list.joined(separator: ","))]}"#),
            "PUT": (200, Self.consent("health_data", granted: true)),
        ]
        APIStub.getDelay = 0.5
        let consents = ConsentsModel(auth: model)
        // The list is read before the grant and answers after it.
        let load = Task { await consents.load() }
        try await Task.sleep(for: .milliseconds(100))
        await consents.set(.health_data, granted: true)
        await load.value
        #expect(consents.isGranted(.health_data))
        // The other purposes still come from the load.
        #expect(consents.consents[.ai_coach]?.granted == false)
    }

    @Test func anOutdatedTextAsksForAnAppUpdate() async {
        defer { URLProtocol.unregisterClass(APIStub.self) }
        APIStub.answer = (
            409, #"{"type":"about:blank","title":"Conflict","status":409,"code":"consent_version_outdated"}"#
        )
        let consents = ConsentsModel(auth: model)
        await consents.set(.health_data, granted: true)
        #expect(consents.failure == .outdatedText && !consents.isGranted(.health_data))
    }

    @Test func savingBodyDataWithoutConsentIsReported() async {
        defer { URLProtocol.unregisterClass(APIStub.self) }
        APIStub.answer = (403, #"{"type":"about:blank","title":"Forbidden","status":403,"code":"consent_required"}"#)
        let result = await model.updateProfile(ProfileUpdate(heightCm: 180), etag: "\"1-x\"")
        #expect(result == .consentRequired && APIStub.request?.method == "PATCH")
    }
}
