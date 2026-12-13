import EnduvaKit
import SwiftUI

/// Onboarding (task 0.13a) after the Stitch "iPhone · Onboarding · Einwilligungen & Health" screen: a step bar, then
/// one step per page. The consents come first on one screen (owner decision 2026-12-03), because height is health data;
/// then body data and goals. Each consent keeps its own toggle and record; "Skip for now" only marks onboarding as done.
struct OnboardingView: View {
    let auth: AuthModel
    let consents: ConsentsModel
    let healthSync: HealthSyncController
    let etag: String
    let onDone: () -> Void

    @State private var flow: OnboardingFlow
    @State private var saving = false
    @State private var failure: ProfileSave?
    @Environment(\.dynamicTypeSize) private var typeSize

    init(
        auth: AuthModel,
        consents: ConsentsModel,
        healthSync: HealthSyncController,
        etag: String,
        onDone: @escaping () -> Void,
        answers: OnboardingModel
    ) {
        self.auth = auth
        self.consents = consents
        self.healthSync = healthSync
        self.etag = etag
        self.onDone = onDone
        _flow = State(
            initialValue: OnboardingFlow(
                consents: consents, answers: answers,
                connectHealth: { healthSync.startConnecting(auth: auth, consents: consents) }))
    }

    var body: some View {
        let healthData = consents.isGranted(.health_data)
        let steps = flow.steps
        let step = flow.step
        VStack(spacing: 0) {
            header(steps, current: step)
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    page(step, healthData: healthData)
                    ConsentFailure(model: consents).font(.footnote)
                    if let failure, failure != .saved {
                        Text(failure == .consentRequired ? "profile.error.consent" : "profile.error.save")
                            .font(.footnote).foregroundStyle(Palette.danger)
                    }
                    actions(step)
                    // Deletion needs no finished onboarding and no profile write (App Review 5.1.1(v)).
                    DeleteAccountButton(auth: auth).font(.footnote).frame(maxWidth: .infinity).padding(.top, 8)
                }
                .padding(16)
            }
        }
        .background(Palette.background)
        .task { await consents.load() }
    }

    private func header(_ steps: [OnboardingStep], current: OnboardingStep) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("onboarding.steps \(steps.count)").font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
                Spacer()
                Button("onboarding.skip") { save(OnboardingModel.skip) }
                    .font(.caption.weight(.semibold)).disabled(saving)
            }
            // Side by side; stacked at accessibility sizes, where the labels wouldn't fit.
            let layout =
                typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 4)) : AnyLayout(HStackLayout(spacing: 4))
            layout {
                ForEach(Array(steps.enumerated()), id: \.element) { index, step in
                    let selected = step == current
                    Button {
                        flow.show(step)
                    } label: {
                        Text("onboarding.tab \(index + 1) \(step.tabLabel)")
                            .font(.caption.weight(.semibold))
                            .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                            .minimumScaleFactor(0.7)
                            .padding(.horizontal, 4)
                            .frame(maxWidth: .infinity, minHeight: 28)
                            .foregroundStyle(selected ? Palette.onPrimary : Palette.muted)
                            .background(selected ? Palette.primary : Palette.surfaceStrong, in: .rect(cornerRadius: 4))
                    }
                    .buttonStyle(.plain)
                    .disabled(flow.deciding)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
        }
        .padding(16)
        .overlay(alignment: .bottom) { Palette.border.frame(height: 1) }
    }

    @ViewBuilder
    private func page(_ step: OnboardingStep, healthData: Bool) -> some View {
        switch step {
        case .consents:
            StepIntro(
                systemImage: "checkmark.shield", title: "onboarding.consents.title", text: "onboarding.consents.text")
            ConsentSetupList(setup: flow.setup)
            NoteBox(text: "onboarding.health.note")
        case .body:
            StepIntro(
                systemImage: "person.text.rectangle", title: "onboarding.body.title", text: "onboarding.body.text")
            FjordCard(spacing: 12) { bodyFields(healthData: healthData) }
            FjordCard(spacing: 8) {
                Text("profile.goals").font(.subheadline.weight(.semibold))
                @Bindable var answers = flow.answers
                ForEach(ProfileGoal.allCases, id: \.self) { goal in GoalOption(goal: goal, goals: $answers.goals) }
            }
        }
    }

    @ViewBuilder
    private func bodyFields(healthData: Bool) -> some View {
        @Bindable var answers = flow.answers
        DatePicker(
            "profile.birthDate",
            selection: Binding(get: { answers.birthDate ?? .now }, set: { answers.birthDate = $0 }),
            in: ...Date.now, displayedComponents: .date)
        // Outside a form a menu picker shows no label, so the row carries it.
        LabeledContent("profile.sex") {
            Picker("profile.sex", selection: $answers.sex) {
                Text("profile.unset").tag(Optional<ProfileSex>.none)
                Text("profile.sex.female").tag(Optional(ProfileSex.female))
                Text("profile.sex.male").tag(Optional(ProfileSex.male))
            }
            .labelsHidden()
        }
        VStack(alignment: .leading, spacing: 4) {
            Text("profile.height").font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
            let height = Binding(
                get: { HealthDataGate.height(answers.heightCm, granted: healthData) },
                set: { answers.heightCm = $0 })
            TextField("profile.height", value: height, format: .number)
                .keyboardType(.decimalPad)
                .textFieldStyle(.fjord)
                .disabled(!healthData)
            if !healthData {
                Text("onboarding.heightNeedsConsent").font(.footnote).foregroundStyle(Palette.muted)
            }
        }
    }

    /// The step's buttons: "Allow all" and "Continue with selection" on the consents, "Finish" on the last step.
    @ViewBuilder
    private func actions(_ step: OnboardingStep) -> some View {
        VStack(spacing: 8) {
            switch step {
            case .consents:
                ConsentSetupButtons(
                    allowAll: { Task { await flow.allowAll() } },
                    continueWithSelection: { Task { await flow.continueWithSelection() } })
            case .body:
                Button("onboarding.finish") { flow.finish.map(save) }.buttonStyle(.fjordPrimary).disabled(saving)
            }
        }
        // While consents are being written, no other decision can be made (`OnboardingFlow`).
        .disabled(flow.deciding)
    }

    private func save(_ update: ProfileUpdate) {
        saving = true
        Task {
            let result = await auth.updateProfile(update, etag: etag)
            saving = false
            if result == .saved || result == .conflict { return onDone() }
            failure = result
        }
    }
}

extension OnboardingStep {
    var tabLabel: Text {
        switch self {
        case .consents: Text("onboarding.tab.consents")
        case .body: Text("onboarding.tab.body")
        }
    }
}

/// A step's icon, title and lead text.
private struct StepIntro: View {
    let systemImage: String
    let title: LocalizedStringKey
    let text: LocalizedStringKey?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Image(systemName: systemImage)
                .foregroundStyle(Palette.primary)
                .frame(width: 40, height: 40)
                .background(Palette.surfaceStrong, in: .circle)
                .accessibilityHidden(true)
            PageTitle(text: title)
            if let text { Text(text).foregroundStyle(Palette.muted) }
        }
    }
}

/// One goal as a selectable row: `primary` outline and a check mark when chosen. Several goals can be chosen.
private struct GoalOption: View {
    let goal: ProfileGoal
    @Binding var goals: Set<ProfileGoal>

    var body: some View {
        let selected = goals.contains(goal)
        Button {
            if selected { goals.remove(goal) } else { goals.insert(goal) }
        } label: {
            HStack {
                goal.label
                Spacer()
                Image(systemName: selected ? "checkmark.circle.fill" : "circle").accessibilityHidden(true)
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(selected ? Palette.primary : Palette.muted)
            .padding(12)
            .background(selected ? Palette.surfaceMuted : Palette.surface, in: .rect(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(selected ? Palette.primary : Palette.border))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
