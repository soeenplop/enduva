import EnduvaKit
import SwiftUI

extension ConsentPurpose {
    var title: Text {
        switch self {
        case .health_data: Text("consent.health_data.title")
        case .ai_nutrition: Text("consent.ai_nutrition.title")
        case .ai_coach: Text("consent.ai_coach.title")
        }
    }

    /// The text of `textVersion` (DRAFT pending owner approval): a new version gets new keys here.
    var text: Text {
        switch self {
        case .health_data: Text("consent.health_data.text.2026-11-draft")
        case .ai_nutrition: Text("consent.ai_nutrition.text.2026-11-draft")
        case .ai_coach: Text("consent.ai_coach.text.2026-11-draft")
        }
    }
}

extension ProfileGoal {
    var label: Text {
        switch self {
        case .endurance: Text("goal.endurance")
        case .strength: Text("goal.strength")
        case .weight_loss: Text("goal.weight_loss")
        case .general_fitness: Text("goal.general_fitness")
        }
    }
}

/// One consent purpose: its text, its state and one button to give or withdraw it. Each purpose is its own decision.
/// Without `showsButton`, the screen around it offers the decision.
struct ConsentCard: View {
    let model: ConsentsModel
    let purpose: ConsentPurpose
    var showsButton = true

    var body: some View {
        let granted = model.isGranted(purpose)
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                purpose.title.font(.manrope(18, relativeTo: .headline)).accessibilityAddTraits(.isHeader)
                Spacer()
                StatusBadge(
                    text: granted ? "consent.granted" : "consent.notGranted",
                    color: granted ? Palette.primary : Palette.muted)
            }
            purpose.text.font(.footnote).foregroundStyle(Palette.muted)
            if showsButton {
                Button(granted ? "consent.withdraw" : "consent.grant") {
                    Task { await model.set(purpose, granted: !granted) }
                }
                .buttonStyle(granted ? .fjordSecondary : .fjordPrimary)
                .disabled(model.pending.contains(purpose))
            }
        }
        .padding(.vertical, 4)
    }
}

/// The consent failure, if any.
struct ConsentFailure: View {
    let model: ConsentsModel

    var body: some View {
        switch model.failure {
        case .unavailable: Text("consent.error").foregroundStyle(Palette.danger)
        case .outdatedText: Text("consent.outdated").foregroundStyle(Palette.danger)
        case nil: EmptyView()
        }
    }
}

/// Settings: every consent, each given or withdrawn with one tap.
struct ConsentsView: View {
    let model: ConsentsModel

    var body: some View {
        List {
            Section {
                Text("consent.intro").font(.footnote)
                ConsentFailure(model: model)
            }
            .fjordCard()
            ForEach(ConsentPurpose.allCases, id: \.self) { purpose in
                Section { ConsentCard(model: model, purpose: purpose) }.fjordCard()
            }
        }
        .fjordList()
        .navigationTitle(Text("consent.title"))
        .task { await model.load() }
        .refreshable { await model.load() }
    }
}
