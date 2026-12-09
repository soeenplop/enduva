import EnduvaKit
import SwiftUI

/// One version of the overall analysis: when it was asked for, then its output (with the "not medical advice" note), a
/// progress line while it is written, or why it isn't there.
struct OverallAnalysisVersionCard: View {
    let version: OverallAnalysisVersion
    let notice: OverallAnalysisModel.Notice?
    /// Reads the version again after opening it failed.
    let retry: () async -> Void

    var body: some View {
        FjordCard(spacing: 12) {
            Text("overallAnalysis.version \(version.requestedAt.formatted(date: .abbreviated, time: .shortened))")
                .font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
            switch version.status {
            case .pending:
                HStack(spacing: 8) {
                    ProgressView()
                    AnalysisHint(text: "analysis.pending")
                }
            case .failed:
                AnalysisHint(text: "analysis.failed")
            case .ready:
                if let output = version.output {
                    OverallAnalysisOutputView(output: output)
                    Text("analysis.aiGenerated").font(.caption).foregroundStyle(Palette.muted)
                } else if notice == .requestFailed {
                    AnalysisAction(title: "analysis.retry", perform: retry)
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
        }
        .accessibilityIdentifier("overallAnalysis.shown")
    }
}

/// The output's sections: state and trends, risks, focus, then the training and nutrition recommendations.
private struct OverallAnalysisOutputView: View {
    let output: OverallAnalysisOutput

    var body: some View {
        section("overallAnalysis.assessment") { paragraph(output.assessment) }
        section("overallAnalysis.risks") {
            if output.risks.isEmpty {
                AnalysisHint(text: "overallAnalysis.noRisks")
            } else {
                bullets(output.risks)
            }
        }
        section("overallAnalysis.focus") { paragraph(output.focus) }
        section("overallAnalysis.training") { bullets(output.training) }
        if !output.nutrition.isEmpty {
            section("overallAnalysis.nutrition") { bullets(output.nutrition) }
        }
    }

    private func section(_ title: LocalizedStringKey, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text)
                .accessibilityAddTraits(.isHeader)
            content()
        }
    }

    private func paragraph(_ text: String) -> some View {
        Text(verbatim: text).font(.body).foregroundStyle(Palette.text).fixedSize(horizontal: false, vertical: true)
    }

    private func bullets(_ items: [String]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: "•").accessibilityHidden(true)
                    Text(verbatim: item).fixedSize(horizontal: false, vertical: true)
                }
                .font(.body).foregroundStyle(Palette.text)
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// The versions, newest first; a tap shows that one, the one on screen has a check mark.
struct OverallAnalysisHistoryCard: View {
    let model: OverallAnalysisModel

    var body: some View {
        FjordCard(spacing: 0) {
            Eyebrow(text: "overallAnalysis.history").padding(.bottom, 8)
            ForEach(model.versions) { version in
                row(version)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("overallAnalysis.history")
    }

    private func row(_ version: OverallAnalysisVersion) -> some View {
        let isShown = model.shown?.id == version.id
        return Button {
            Task { await model.open(version.id) }
        } label: {
            HStack(spacing: 8) {
                Text(verbatim: version.requestedAt.formatted(date: .abbreviated, time: .shortened))
                    .font(.subheadline).foregroundStyle(Palette.text)
                Spacer()
                switch version.status {
                case .pending: StatusBadge(text: "overallAnalysis.status.pending", color: Palette.muted)
                case .failed: StatusBadge(text: "overallAnalysis.status.failed", color: Palette.danger)
                case .ready: EmptyView()
                }
                Image(systemName: "checkmark").font(.caption.weight(.semibold)).foregroundStyle(Palette.primary)
                    .opacity(isShown ? 1 : 0)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: 44)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isShown ? .isSelected : [])
        .accessibilityIdentifier("overallAnalysis.version")
    }
}
