import EnduvaAPIClient
import Foundation
import Testing

@testable import EnduvaKit

@Suite struct OverallAnalysisSourceTests {
    @Test func mapsAVersionAndTheHistory() throws {
        let id = UUID()
        let output = Components.Schemas.OverallAnalysisOutput(
            assessment: "Steady.", risks: [], focus: "Sleep.", training: ["Easy runs."], nutrition: [])
        let ready = Components.Schemas.OverallAnalysis(
            id: id.uuidString.lowercased(), status: .ready, output: output, requestedAt: Date(timeIntervalSince1970: 0))
        let version = try APIOverallAnalysisSource.version(ready)
        #expect(version.id == id)
        #expect(version.status == .ready)
        #expect(version.output?.focus == "Sleep.")
        let list = Components.Schemas.OverallAnalysisList(availability: .ai_consent_required, versions: [ready])
        let history = try APIOverallAnalysisSource.history(list)
        #expect(history.availability == .consentRequired)
        #expect(history.versions == [version])
    }

    @Test func aBrokenIdIsUnavailable() {
        let broken = Components.Schemas.OverallAnalysis(id: "nope", status: .pending, requestedAt: .now)
        #expect(throws: OverallAnalysisProblem.unavailable) { try APIOverallAnalysisSource.version(broken) }
    }

    @Test func mapsTheProblems() {
        #expect(APIOverallAnalysisSource.problem(code: "ai_quota_exceeded") == .quotaExceeded)
        #expect(APIOverallAnalysisSource.problem(code: "ai_consent_required") == .consentRequired)
        #expect(APIOverallAnalysisSource.problem(code: "consent_required") == .healthConsentRequired)
        #expect(APIOverallAnalysisSource.problem(code: "ai_unavailable") == .notConfigured)
        #expect(APIOverallAnalysisSource.problem(code: "rate_limited") == .unavailable)
        #expect(APIOverallAnalysisSource.problem(code: nil) == .unavailable)
    }
}

@MainActor @Suite struct OverallAnalysisModelTests {
    private static let output = OverallAnalysisOutput(
        assessment: "Steady.", risks: ["Low sleep."], focus: "Recover.", training: ["Easy runs."], nutrition: [])
    private let older = OverallAnalysisVersion(id: UUID(), status: .ready, requestedAt: Date(timeIntervalSince1970: 0))
    private let newer = OverallAnalysisVersion(id: UUID(), status: .ready, requestedAt: Date(timeIntervalSince1970: 9))

    private func full(_ version: OverallAnalysisVersion) -> OverallAnalysisVersion {
        var full = version
        full.output = Self.output
        return full
    }

    private func model(
        availability: OverallAnalysisAvailability = .available, versions: [OverallAnalysisVersion]? = nil,
        generate: @escaping @MainActor () async throws -> OverallAnalysisVersion = {
            throw OverallAnalysisProblem.unavailable
        }
    ) -> OverallAnalysisModel {
        let history = OverallAnalysisHistory(availability: availability, versions: versions ?? [newer, older])
        let versions = history.versions
        return OverallAnalysisModel(
            pollInterval: .milliseconds(10),
            requests: .init(
                history: { history },
                version: { id in
                    guard let found = versions.first(where: { $0.id == id }) else {
                        throw OverallAnalysisProblem.unavailable
                    }
                    return found.status == .ready ? full(found) : found
                },
                generate: generate))
    }

    @Test func loadsTheHistoryAndShowsTheNewest() async {
        let model = model()
        await model.load()
        #expect(model.state == .loaded)
        #expect(model.versions.map(\.id) == [newer.id, older.id])
        #expect(model.shown == full(newer))
        #expect(model.canGenerate)
    }

    @Test func opensAnOlderVersion() async {
        let model = model()
        await model.load()
        await model.open(older.id)
        #expect(model.shown == full(older))
    }

    @Test func anEmptyHistoryShowsNothing() async {
        let model = model(versions: [])
        await model.load()
        #expect(model.state == .loaded)
        #expect(model.shown == nil)
    }

    @Test func generatingPutsThePendingVersionOnTopAndDropsFailedOnes() async {
        let failed = OverallAnalysisVersion(id: UUID(), status: .failed, requestedAt: .now)
        let pending = OverallAnalysisVersion(id: UUID(), status: .pending, requestedAt: .now)
        let model = model(versions: [failed, older], generate: { pending })
        await model.load()
        await model.generate()
        #expect(model.versions.map(\.id) == [pending.id, older.id])
        #expect(model.shown == pending)
        #expect(!model.canGenerate)
    }

    @Test func aQuotaErrorKeepsTheVersionAndSaysSo() async {
        let model = model(generate: { throw OverallAnalysisProblem.quotaExceeded })
        await model.load()
        await model.generate()
        #expect(model.notice == .quotaExceeded)
        #expect(model.shown == full(newer))
    }

    @Test func aMissingConsentTurnsGeneratingOff() async {
        let model = model(generate: { throw OverallAnalysisProblem.consentRequired })
        await model.load()
        await model.generate()
        #expect(model.availability == .consentRequired)
        #expect(!model.canGenerate)
    }

    @Test func aMissingHealthConsentShowsItsHint() async {
        let model = OverallAnalysisModel(
            requests: .init(
                history: { throw OverallAnalysisProblem.healthConsentRequired },
                version: { _ in throw OverallAnalysisProblem.unavailable },
                generate: { throw OverallAnalysisProblem.unavailable }))
        await model.load()
        #expect(model.state == .healthConsentRequired)
    }

    @Test func aFailedFirstLoadShowsTheRetry() async {
        let model = OverallAnalysisModel(
            requests: .init(
                history: { throw OverallAnalysisProblem.unavailable },
                version: { _ in throw OverallAnalysisProblem.unavailable },
                generate: { throw OverallAnalysisProblem.unavailable }))
        await model.load()
        #expect(model.state == .failed)
    }

    @Test func pollsThePendingVersionUntilReady() async {
        let pending = OverallAnalysisVersion(id: UUID(), status: .pending, requestedAt: .now)
        var reads = 0
        let model = OverallAnalysisModel(
            pollInterval: .milliseconds(10),
            requests: .init(
                history: { OverallAnalysisHistory(availability: .available, versions: [pending]) },
                version: { _ in
                    reads += 1
                    guard reads >= 3 else { return pending }
                    var ready = pending
                    ready.status = .ready
                    ready.output = Self.output
                    return ready
                },
                generate: { pending }))
        let run = Task { await model.run() }
        while model.shown?.status != .ready { await Task.yield() }
        try? await Task.sleep(for: .milliseconds(50))
        run.cancel()
        await run.value
        #expect(reads == 3)
        #expect(model.versions.first?.status == .ready)
        #expect(model.canGenerate)
    }
}
