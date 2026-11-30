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

/// In the API suite: each test has its own `APIStub.Server`.
extension APIClientTests {
    private static func consent(_ purpose: String, granted: Bool) -> String {
        let version = granted ? #""2026-11-draft""# : "null"
        let at = granted ? #""2026-11-29T10:00:00.000Z""# : "null"
        return #"{"purpose":"\#(purpose)","granted":\#(granted),"consentVersion":\#(version),"#
            + #""grantedAt":\#(at),"currentVersion":"2026-11-draft"}"#
    }

    @Test func loadsEveryConsent() async {
        let list = [Self.consent("health_data", granted: true), Self.consent("ai_coach", granted: false)]
        server.answer = (200, #"{"consents":[\#(list.joined(separator: ","))]}"#)
        let consents = ConsentsModel(auth: model)
        await consents.load()
        #expect(consents.isGranted(.health_data) && !consents.isGranted(.ai_coach) && consents.failure == nil)
    }

    /// Settings never show "not given" for a purpose whose state the server hasn't sent.
    @Test func theStateStaysUnknownUntilTheListArrives() async {
        let consents = ConsentsModel(auth: model)
        #expect(!consents.loaded)
        server.answer = (503, #"{"type":"about:blank","title":"x","status":503,"code":"x"}"#)
        await consents.load()
        #expect(!consents.loaded && consents.failure == .unavailable)
        server.answer = (200, #"{"consents":[\#(Self.consent("health_data", granted: true))]}"#)
        await consents.load()
        #expect(consents.loaded && consents.failure == nil && consents.isGranted(.health_data))
    }

    /// A write that fails while the first load runs: the load skips that purpose, so it stays unknown (never "not
    /// given") until the list is read again after the failure, which then shows the server's state.
    @Test func aFailedWriteDuringTheFirstLoadReadsTheListAgain() async throws {
        let list = [Self.consent("health_data", granted: true), Self.consent("ai_coach", granted: false)]
        server.answers = [
            "GET": (200, #"{"consents":[\#(list.joined(separator: ","))]}"#),
            "PUT": (503, #"{"type":"about:blank","title":"x","status":503,"code":"x"}"#),
        ]
        server.delays = ["GET": 0.5]
        let consents = ConsentsModel(auth: model)
        let load = Task { await consents.load() }
        try await Task.sleep(for: .milliseconds(100))
        let withdrawal = Task { await consents.set(.health_data, granted: false) }
        await load.value
        // The overlapping load skipped the purpose being written: unknown, not "not given".
        #expect(consents.loaded && !consents.isKnown(.health_data) && consents.isKnown(.ai_coach))
        await withdrawal.value
        #expect(consents.isKnown(.health_data) && consents.isGranted(.health_data))
        #expect(consents.failure == .unavailable && consents.pending.isEmpty)
    }

    /// A grant whose answer is lost and whose re-read fails too: unknown (Settings shows retry), never the old state.
    @Test func aFailedWriteAndAFailedReReadLeaveThePurposeUnknown() async {
        let failed = (503, #"{"type":"about:blank","title":"x","status":503,"code":"x"}"#)
        server.answer = (200, #"{"consents":[\#(Self.consent("ai_coach", granted: false))]}"#)
        let consents = ConsentsModel(auth: model)
        await consents.load()
        #expect(consents.isKnown(.ai_coach) && !consents.isGranted(.ai_coach))
        server.answer = failed
        await consents.set(.ai_coach, granted: true)
        // `loaded` with an unknown purpose: its row shows "Unknown" and the retry button.
        #expect(consents.loaded && !consents.isKnown(.ai_coach) && consents.failure == .unavailable)
    }

    /// A refresh that starts during a write, which then fails, may predate the write: when it lands it must not restore
    /// the old state, so the purpose stays unknown when the recovery read fails too.
    @Test func aRefreshFromDuringAFailedWriteDoesNotRestoreTheOldState() async throws {
        let failed = (503, #"{"type":"about:blank","title":"x","status":503,"code":"x"}"#)
        let stale = (200, #"{"consents":[\#(Self.consent("ai_coach", granted: false))]}"#)
        server.answers = ["GET": stale]
        let consents = ConsentsModel(auth: model)
        await consents.load()
        server.answers = ["GET": stale, "PUT": failed]
        server.delays = ["PUT": 0.3, "GET": 0.6]
        let grant = Task { await consents.set(.ai_coach, granted: true) }
        try await Task.sleep(for: .milliseconds(100))
        // Asked during the write, answered with the old state after the write has failed.
        let refresh = Task { await consents.load() }
        try await Task.sleep(for: .milliseconds(100))
        server.answers = ["GET": failed, "PUT": failed]
        await refresh.value
        await grant.value
        #expect(!consents.isKnown(.ai_coach) && consents.failure == .unavailable)
    }

    @Test func givesAndWithdrawsOnePurposeWithTheShownTextAndTheSource() async {
        let consents = ConsentsModel(auth: model)
        server.answer = (200, Self.consent("ai_nutrition", granted: true))
        await consents.set(.ai_nutrition, granted: true)
        #expect(server.request?.method == "PUT" && server.request?.path == "/v1/me/consents/ai_nutrition")
        #expect(server.request?.body["consentVersion"] as? String == "2026-11-draft")
        #expect(server.request?.body["source"] as? String == "ios" && consents.isGranted(.ai_nutrition))
        server.answer = (200, Self.consent("ai_nutrition", granted: false))
        await consents.set(.ai_nutrition, granted: false)
        #expect(server.request?.body["granted"] as? Bool == false && server.request?.body["consentVersion"] == nil)
        #expect(!consents.isGranted(.ai_nutrition) && consents.pending.isEmpty)
    }

    @Test func aLoadThatOverlapsAChangeDoesNotUndoIt() async throws {
        let list = [Self.consent("health_data", granted: false), Self.consent("ai_coach", granted: false)]
        server.answers = [
            "GET": (200, #"{"consents":[\#(list.joined(separator: ","))]}"#),
            "PUT": (200, Self.consent("health_data", granted: true)),
        ]
        server.delays = ["GET": 0.5]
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
        server.answer = (
            409, #"{"type":"about:blank","title":"Conflict","status":409,"code":"consent_version_outdated"}"#
        )
        let consents = ConsentsModel(auth: model)
        await consents.set(.health_data, granted: true)
        #expect(consents.failure == .outdatedText && !consents.isGranted(.health_data))
    }

    @Test func savingBodyDataWithoutConsentIsReported() async {
        server.answer = (403, #"{"type":"about:blank","title":"Forbidden","status":403,"code":"consent_required"}"#)
        let result = await model.updateProfile(ProfileUpdate(heightCm: 180), etag: "\"1-x\"")
        #expect(result == .consentRequired && server.request?.method == "PATCH")
    }

    /// Starts a health-data decision that the stub answers after 0.5 s, and waits until it is on its way.
    private func pendingDecision(_ flow: OnboardingFlow, grant: Bool) async throws -> Task<Void, Never> {
        server.delays = ["PUT": 0.5]
        let decision = Task { grant ? await flow.grantHealthData() : await flow.withdrawHealthData() }
        while !flow.deciding { try await Task.sleep(for: .milliseconds(10)) }
        return decision
    }

    @Test func nothingElseHappensWhileTheHealthDataGrantIsPending() async throws {
        server.answer = (200, Self.consent("health_data", granted: true))
        let flow = OnboardingFlow(consents: ConsentsModel(auth: model), answers: OnboardingModel())
        let grant = try await pendingDecision(flow, grant: true)
        // "Decline", the step bar and "Finish" while the grant runs.
        flow.next()
        flow.show(.ai)
        #expect(flow.step == .healthData && flow.finish == nil)
        await grant.value
        #expect(flow.consents.isGranted(.health_data) && flow.step == .body && flow.finish != nil)
    }

    @Test func finishWaitsForAPendingWithdrawal() async throws {
        server.answer = (200, Self.consent("health_data", granted: true))
        let answers = OnboardingModel()
        answers.heightCm = 180
        let flow = OnboardingFlow(consents: ConsentsModel(auth: model), answers: answers)
        await flow.grantHealthData()
        flow.show(.ai)
        server.answer = (200, Self.consent("health_data", granted: false))
        let withdrawal = try await pendingDecision(flow, grant: false)
        #expect(flow.finish == nil)
        await withdrawal.value
        // Height is health data: without the consent it is not sent.
        #expect(flow.finish?.heightCm == nil && flow.finish?.onboardingCompleted == true)
    }
}
