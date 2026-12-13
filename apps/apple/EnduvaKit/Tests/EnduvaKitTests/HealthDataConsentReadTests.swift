import Foundation
import Testing

@testable import EnduvaKit

/// Health-data reads the server refuses without the `health_data` consent (`403 consent_required`, #516) say so, so the
/// app can show the consent hint instead of a generic failure.
@Suite struct HealthDataConsentReadTests {
    let server = APIStub.server()
    let consentRequired = (403, #"{"type":"about:blank","title":"Forbidden","status":403,"code":"consent_required"}"#)

    @Test func activityPreviewReportsTheMissingConsent() async {
        server.answers["GET"] = consentRequired
        let source = APIActivityDetailSource(client: server.config.api.client { "access" })
        await #expect(throws: ActivityDetailUnavailable(consentRequired: true)) {
            try await source.preview(activityId: UUID())
        }
    }

    @Test func activityPreviewFailsPlainlyOnAnyOtherError() async {
        let unavailable = #"{"type":"about:blank","title":"Unavailable","status":503,"code":"database_unavailable"}"#
        server.answers["GET"] = (503, unavailable)
        let source = APIActivityDetailSource(client: server.config.api.client { "access" })
        await #expect(throws: ActivityDetailUnavailable()) { try await source.preview(activityId: UUID()) }
    }

    @Test func trainingLoadReportsTheMissingConsent() async {
        server.answers["GET"] = consentRequired
        let source = APITrainingLoadSource(client: server.config.api.client { "access" })
        await #expect(throws: TrainingLoadUnavailable(consentRequired: true)) {
            try await source.snapshot(today: .now, calendar: .current)
        }
    }

    @Test func vo2maxReportsTheMissingConsent() async {
        server.answers["GET"] = consentRequired
        let source = APIVo2maxSource(client: server.config.api.client { "access" })
        await #expect(throws: Vo2maxUnavailable(consentRequired: true)) {
            try await source.trend(today: .now, calendar: .current)
        }
    }
}
