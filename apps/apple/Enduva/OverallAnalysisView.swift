import EnduvaKit
import SwiftUI

/// The overall AI analysis (#520): a button to generate a new version, the version on screen (the newest by default,
/// polled while it is written) with its state and trends, risks, focus and recommendations, and the version history,
/// where a tap opens an older one. Hints with the way to the consents when a consent is missing, and the quota notice.
struct OverallAnalysisView: View {
    @State private var model: OverallAnalysisModel
    let consents: ConsentsModel?

    init(model: OverallAnalysisModel, consents: ConsentsModel?) {
        _model = State(initialValue: model)
        self.consents = consents
    }

    var body: some View {
        CardPage {
            PageTitle(text: "overallAnalysis.title")
            Text("overallAnalysis.intro").font(.subheadline).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            content
        }
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.load() }
        .task { await model.run() }
    }

    @ViewBuilder private var content: some View {
        switch model.state {
        case .loading:
            FjordCard { ProgressView().frame(maxWidth: .infinity) }
        case .failed:
            FjordCard(spacing: 8) {
                AnalysisHint(text: "overallAnalysis.loadFailed")
                AnalysisAction(title: "analysis.retry") { await model.load() }
            }
        case .healthConsentRequired:
            FjordCard(spacing: 8) {
                AnalysisHint(text: "overallAnalysis.healthConsentRequired")
                consentLink
            }
        case .loaded:
            generateCard
            if let shown = model.shown {
                OverallAnalysisVersionCard(version: shown, notice: model.notice) { await model.retryShown() }
            }
            if !model.versions.isEmpty { OverallAnalysisHistoryCard(model: model) }
        }
    }

    private var generateCard: some View {
        FjordCard(spacing: 8) {
            switch model.availability {
            case .available:
                if model.versions.isEmpty { AnalysisHint(text: "overallAnalysis.none") }
                Button("overallAnalysis.generate") { Task { await model.generate() } }
                    .buttonStyle(.fjordPrimary)
                    .disabled(!model.canGenerate)
                    .accessibilityIdentifier("overallAnalysis.generate")
            case .notConfigured:
                AnalysisHint(text: "analysis.notConfigured")
            case .consentRequired:
                AnalysisHint(text: "analysis.consentRequired")
                consentLink
            }
            switch model.notice {
            case .quotaExceeded: AnalysisHint(text: "analysis.quotaExceeded")
            case .requestFailed: AnalysisHint(text: "analysis.requestFailed")
            case nil: EmptyView()
            }
        }
        .accessibilityIdentifier("overallAnalysis.generateCard")
    }

    @ViewBuilder private var consentLink: some View {
        if let consents {
            NavigationLink("analysis.consentLink") { ConsentsView(model: consents) }
                .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
                .accessibilityIdentifier("overallAnalysis.consentLink")
        }
    }
}

/// The Training tab's way into the overall analysis.
struct OverallAnalysisLinkCard<Destination: View>: View {
    @ViewBuilder let destination: () -> Destination

    var body: some View {
        NavigationLink {
            destination()
        } label: {
            FjordCard(spacing: 8) {
                HStack(spacing: 16) {
                    IconTile(systemName: "sparkles")
                    VStack(alignment: .leading, spacing: 4) {
                        CardTitle(text: "overallAnalysis.title")
                        Text("overallAnalysis.card.text").font(.subheadline).foregroundStyle(Palette.muted)
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(Palette.muted)
                        .accessibilityHidden(true)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("overallAnalysis.card")
    }
}

/// A quiet line of status text in an analysis card.
struct AnalysisHint: View {
    let text: LocalizedStringKey

    var body: some View {
        Text(text).font(.subheadline).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
    }
}

/// A text button in an analysis card that runs `perform`.
struct AnalysisAction: View {
    let title: LocalizedStringKey
    let perform: () async -> Void

    var body: some View {
        Button(title) { Task { await perform() } }
            .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
    }
}

#Preview {
    let ready = OverallAnalysisVersion(id: UUID(), status: .ready, requestedAt: .now)
    let model = OverallAnalysisModel(
        requests: .init(
            history: { OverallAnalysisHistory(availability: .available, versions: [ready]) },
            version: { _ in
                var full = ready
                full.output = OverallAnalysisOutput(
                    assessment: "Your base is growing steadily; the form is slightly negative.",
                    risks: ["Little sleep after hard sessions."], focus: "Two easy weeks with one interval session.",
                    training: ["Keep the long run easy.", "One strength session per week."],
                    nutrition: ["About 1.8 g protein per kg."])
                return full
            },
            generate: { ready }))
    NavigationStack { OverallAnalysisView(model: model, consents: nil) }
}
