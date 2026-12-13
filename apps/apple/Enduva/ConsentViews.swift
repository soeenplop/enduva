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
                    text: model.isKnown(purpose)
                        ? (granted ? "consent.granted" : "consent.notGranted") : "consent.unknownShort",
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

/// What a screen shows when the server hides health data for want of the `health_data` consent: the hint and, with the
/// consents model, a link to the consent settings.
struct HealthDataConsentHint: View {
    let text: LocalizedStringKey
    let consents: ConsentsModel?

    var body: some View {
        Text(text).font(.subheadline).foregroundStyle(Palette.muted)
        if let consents {
            NavigationLink("healthData.consentLink") { ConsentsView(model: consents) }
                .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
                .accessibilityIdentifier("healthData.consentLink")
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

/// Settings: each consent with its state and date. Withdrawing takes one tap; giving one opens its text first.
struct ConsentSettingsCard: View {
    let model: ConsentsModel

    var body: some View {
        FjordCard(spacing: 12) {
            CardTitle(text: "consent.title")
            Text("settings.consents.note").font(.footnote).foregroundStyle(Palette.muted)
            if model.loaded {
                ConsentFailure(model: model).font(.footnote)
                ForEach(ConsentPurpose.allCases, id: \.self) { purpose in
                    row(purpose)
                }
            } else if model.failure == nil {
                ProgressView().frame(maxWidth: .infinity)
            } else {
                // Unknown is never shown as "not given": without the list, no state and no action.
                Text("consent.unknown").font(.footnote).foregroundStyle(Palette.muted)
                Button("profile.retry") { Task { await model.load() } }.buttonStyle(.fjordSecondary)
            }
            NavigationLink("consent.texts") { ConsentsView(model: model) }.font(.subheadline.weight(.semibold))
                .foregroundStyle(Palette.primary)
        }
        .task { await model.load() }
    }

    private func row(_ purpose: ConsentPurpose) -> some View {
        let consent = model.consents[purpose]
        let granted = consent?.granted == true
        return HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                purpose.title.font(.subheadline.weight(.semibold))
                Group {
                    if consent == nil {
                        Text("consent.unknownShort")
                    } else if granted, let date = consent?.grantedAt {
                        Text("consent.grantedOn \(date.formatted(date: .numeric, time: .omitted))")
                    } else {
                        Text(granted ? "consent.granted" : "consent.notGranted")
                    }
                }
                .font(.footnote).foregroundStyle(Palette.muted)
            }
            Spacer()
            if consent == nil {
                // Unknown (e.g. a failed write overlapped the load): no guessed state and no guessed action.
                Button("profile.retry") { Task { await model.load() } }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Palette.primary)
                    .disabled(model.pending.contains(purpose))
            } else if granted {
                Button("consent.withdrawShort") { Task { await model.set(purpose, granted: false) } }
                    .accessibilityLabel(Text("consent.withdrawFor \(purpose.title)"))
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Palette.secondary)
                    .disabled(model.pending.contains(purpose))
            } else {
                NavigationLink("consent.review") { ConsentsView(model: model) }.font(.footnote.weight(.semibold))
                    .accessibilityLabel(Text("consent.reviewFor \(purpose.title)"))
                    .foregroundStyle(Palette.primary)
            }
        }
        .padding(12)
        .background(Palette.surfaceMuted, in: .rect(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.border))
    }
}

/// The one consent screen's purposes (owner decision 2026-12-03): each with its title, its text and its own toggle.
struct ConsentSetupList: View {
    let setup: ConsentSetupModel

    var body: some View {
        ForEach(ConsentSetupModel.purposes, id: \.self) { purpose in
            FjordCard(spacing: 8) {
                Toggle(isOn: Binding(get: { setup.isSelected(purpose) }, set: { setup.select(purpose, $0) })) {
                    purpose.title.font(.manrope(18, relativeTo: .headline))
                }
                .accessibilityIdentifier("consent.toggle.\(purpose.rawValue)")
                purpose.text.font(.footnote).foregroundStyle(Palette.muted)
                if setup.failed.contains(purpose) {
                    Text("consent.setup.failed").font(.footnote).foregroundStyle(Palette.danger)
                }
            }
        }
        .disabled(setup.working)
    }
}

/// "Allow all" and the equally visible "Continue with selection".
struct ConsentSetupButtons: View {
    let allowAll: () -> Void
    let continueWithSelection: () -> Void

    var body: some View {
        Button("consent.setup.allowAll", action: allowAll).buttonStyle(.fjordPrimary)
            .accessibilityIdentifier("consent.setup.allowAll")
        Button("consent.setup.continue", action: continueWithSelection).buttonStyle(.fjordSecondary)
            .accessibilityIdentifier("consent.setup.continue")
    }
}

/// One tap to connect Apple Health: without the health-data consent, a sheet shows its text first and gives it on
/// confirm; then the HealthKit OS dialog and the import follow (`ConsentSetupModel.connectAppleHealth`).
struct ConnectHealthButton: View {
    let consents: ConsentsModel
    @State private var setup: ConsentSetupModel
    @State private var confirming = false

    init(auth: AuthModel, consents: ConsentsModel, healthSync: HealthSyncController) {
        self.consents = consents
        _setup = State(
            initialValue: ConsentSetupModel(
                store: consents, connectHealth: { healthSync.startConnecting(auth: auth, consents: consents) }))
    }

    var body: some View {
        Button("healthImport.connect") {
            if consents.isGranted(.health_data) {
                Task { await setup.connectAppleHealth() }
            } else {
                confirming = true
            }
        }
        .buttonStyle(.fjordPrimary)
        .disabled(setup.working)
        .sheet(isPresented: $confirming) { confirmation }
    }

    private var confirmation: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                PageTitle(text: "healthImport.connect")
                FjordCard(spacing: 8) {
                    ConsentPurpose.health_data.title.font(.manrope(18, relativeTo: .headline))
                    ConsentPurpose.health_data.text.font(.footnote).foregroundStyle(Palette.muted)
                }
                Text("healthImport.confirm.note").font(.footnote).foregroundStyle(Palette.muted)
                ConsentFailure(model: consents).font(.footnote)
                Button("healthImport.confirm.allow") {
                    Task { if await setup.connectAppleHealth() { confirming = false } }
                }
                .buttonStyle(.fjordPrimary)
                Button("healthImport.confirm.cancel") { confirming = false }.buttonStyle(.fjordSecondary)
            }
            .padding(16)
            .disabled(setup.working)
        }
        .background(Palette.background)
        .presentationDetents([.medium, .large])
    }
}
