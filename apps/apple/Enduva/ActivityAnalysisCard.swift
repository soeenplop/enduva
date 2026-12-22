import EnduvaKit
import SwiftUI

/// The AI analysis of an activity (task 1.9c) or a strength workout (#520): the text with an "AI-generated" note and
/// Regenerate when it is ready, a progress line while it is written (polled while the card is visible), a button to ask
/// for one, a retry after a failure, and quiet hints when AI is off or its consent isn't given (with the way to the
/// consents).
struct ActivityAnalysisCard: View {
    /// The requests for one activity or workout (by its id), on the current session.
    struct Requests {
        let fetch: @MainActor (UUID) async throws -> ActivityAnalysisStatus
        let regenerate: @MainActor (UUID) async throws -> ActivityAnalysisStatus
        let consents: ConsentsModel?

        @MainActor func model(id: UUID) -> ActivityAnalysisModel {
            ActivityAnalysisModel(fetch: { try await fetch(id) }, regenerate: { try await regenerate(id) })
        }
    }

    let model: ActivityAnalysisModel
    let consents: ConsentsModel?
    /// The hint before the first analysis, naming what is analysed.
    var noneHint: LocalizedStringKey = "analysis.none"

    var body: some View {
        FjordCard(spacing: 8) {
            Eyebrow(text: "analysis.title")
            content
            switch model.notice {
            case .quotaExceeded: hint("analysis.quotaExceeded")
            case .requestFailed: hint("analysis.requestFailed")
            case nil: EmptyView()
            }
        }
        .accessibilityIdentifier("analysis.card")
        .task { await model.run() }
    }

    @ViewBuilder private var content: some View {
        switch model.state {
        case .loading:
            ProgressView().frame(maxWidth: .infinity)
        case .failed:
            hint("analysis.loadFailed")
            action("analysis.retry") { await model.load() }
        case .loaded(let status):
            loaded(status)
        }
    }

    @ViewBuilder private func loaded(_ status: ActivityAnalysisStatus) -> some View {
        switch status {
        case .ready(let text):
            Text(verbatim: text).font(.body).foregroundStyle(Palette.text).fixedSize(horizontal: false, vertical: true)
            Text("analysis.aiGenerated").font(.caption).foregroundStyle(Palette.muted)
            action("analysis.regenerate") { await model.regenerate() }
        case .pending:
            HStack(spacing: 8) {
                ProgressView()
                hint("analysis.pending")
            }
        case .none:
            hint(noneHint)
            action("analysis.request") { await model.regenerate() }
        case .failed:
            hint("analysis.failed")
            action("analysis.retry") { await model.regenerate() }
        case .notConfigured:
            hint("analysis.notConfigured")
        case .consentRequired:
            hint("analysis.consentRequired")
            if let consents {
                NavigationLink("analysis.consentLink") { ConsentsView(model: consents) }
                    .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
                    .accessibilityIdentifier("analysis.consentLink")
            }
        case .healthConsentRequired:
            HealthDataConsentHint(text: "analysis.healthConsentRequired", consents: consents)
        }
    }

    private func hint(_ text: LocalizedStringKey) -> some View {
        Text(text).font(.subheadline).foregroundStyle(Palette.muted)
    }

    private func action(_ title: LocalizedStringKey, _ perform: @escaping () async -> Void) -> some View {
        Button(title) { Task { await perform() } }
            .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
    }
}

#Preview {
    let model = ActivityAnalysisModel(
        fetch: { .ready("Even pacing throughout; the heart rate drifted only in the last 2 km.") },
        regenerate: { .pending })
    NavigationStack { ActivityAnalysisCard(model: model, consents: nil).padding() }
}
