import EnduvaKit
import SwiftUI

/// Onboarding (task 0.13a) after the Stitch "iPhone · Onboarding · Einwilligungen & Health" screen: a step bar, then
/// one step per page. The health-data consent comes first because height is health data; then body data and goals,
/// then the optional AI consents. Each consent is its own decision; "Skip for now" only marks onboarding as done.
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
        _flow = State(initialValue: OnboardingFlow(consents: consents, answers: answers))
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
                    actions(step, steps: steps, healthData: healthData)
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
        case .healthData:
            StepIntro(systemImage: "checkmark.shield", title: "onboarding.health.title", text: nil)
            FjordCard { ConsentCard(model: consents, purpose: .health_data, showsButton: false) }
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
        case .healthKit:
            StepIntro(
                systemImage: "heart.fill",
                title: "onboarding.healthKit.title",
                text: "onboarding.healthKit.text")
            FjordCard(spacing: 12) {
                HStack(alignment: .firstTextBaseline) {
                    Text(verbatim: "Apple Health").font(.manrope(18, relativeTo: .headline))
                        .accessibilityAddTraits(.isHeader)
                    Spacer()
                    StatusBadge(
                        text: healthSync.authorizationState == .requested
                            ? "healthImport.status.requested" : "settings.notConnected",
                        color: healthSync.authorizationState == .requested ? Palette.primary : Palette.muted)
                }
                Text("onboarding.healthKit.categories").font(.footnote).foregroundStyle(Palette.muted)
                if healthSync.authorizationState != .requested {
                    Button("onboarding.healthKit.connect") {
                        Task { await healthSync.connect(auth: auth, consents: consents) }
                    }
                    .buttonStyle(.fjordPrimary)
                    .disabled(healthSync.isWorking)
                }
            }
            NoteBox(text: "onboarding.healthKit.note")
        case .ai:
            StepIntro(systemImage: "sparkles", title: "onboarding.ai.title", text: "onboarding.ai.text")
            FjordCard { ConsentCard(model: consents, purpose: .ai_nutrition) }
            FjordCard { ConsentCard(model: consents, purpose: .ai_coach) }
            NoteBox(text: "onboarding.ai.note")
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
            TextField("profile.height", value: $answers.heightCm, format: .number)
                .keyboardType(.decimalPad)
                .textFieldStyle(.fjord)
                .disabled(!healthData)
            if !healthData {
                Text("onboarding.heightNeedsConsent").font(.footnote).foregroundStyle(Palette.muted)
            }
        }
    }

    /// The step's buttons: the health-data decision, "Continue", or "Finish" on the last step.
    @ViewBuilder
    private func actions(_ step: OnboardingStep, steps: [OnboardingStep], healthData: Bool) -> some View {
        VStack(spacing: 8) {
            if step == .healthData && !healthData {
                Button("consent.grant") { Task { await flow.grantHealthData() } }.buttonStyle(.fjordPrimary)
                Button("onboarding.health.decline") { flow.next() }.buttonStyle(.fjordSecondary)
            } else if step == steps.last {
                Button("onboarding.finish") { flow.finish.map(save) }.buttonStyle(.fjordPrimary).disabled(saving)
            } else {
                Button("onboarding.next") { flow.next() }.buttonStyle(.fjordPrimary)
                if step == .healthData {
                    Button("consent.withdraw") { Task { await flow.withdrawHealthData() } }.buttonStyle(.fjordSecondary)
                }
            }
        }
        // While a health-data grant or withdrawal is on its way, no other decision can be made (`OnboardingFlow`).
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
        case .healthData: Text("onboarding.tab.health")
        case .body: Text("onboarding.tab.body")
        case .healthKit: Text("onboarding.tab.healthKit")
        case .ai: Text("onboarding.tab.ai")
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
