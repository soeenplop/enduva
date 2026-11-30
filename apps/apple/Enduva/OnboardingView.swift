import EnduvaKit
import SwiftUI

/// Onboarding (task 0.13a): the health-data consent, body data and goals, then the optional AI consents. Each consent
/// is its own decision; "Skip for now" only marks onboarding as done.
struct OnboardingView: View {
    let auth: AuthModel
    let consents: ConsentsModel
    let etag: String
    let onDone: () -> Void

    @State var answers: OnboardingModel
    @State private var saving = false
    @State private var failure: ProfileSave?

    var body: some View {
        let healthData = consents.isGranted(.health_data)
        NavigationStack {
            Form {
                Section { Text("onboarding.intro").font(.footnote) }.fjordCard()
                ForEach(answers.steps(healthDataGranted: healthData), id: \.self) { step in
                    section(step, healthData: healthData).fjordCard()
                }
                Section {
                    ConsentFailure(model: consents)
                    if let failure, failure != .saved {
                        Text(failure == .consentRequired ? "profile.error.consent" : "profile.error.save")
                            .foregroundStyle(Palette.danger)
                    }
                    Button("onboarding.finish") { save(answers.update(healthDataGranted: healthData)) }
                        .disabled(saving)
                    Button("onboarding.skip") { save(OnboardingModel.skip) }.disabled(saving)
                }
                .fjordCard()
                // Deletion needs no finished onboarding and no profile write (App Review 5.1.1(v)).
                DeleteAccountSection(auth: auth).fjordCard()
            }
            .fjordList()
            .navigationTitle(Text("onboarding.title"))
            .task { await consents.load() }
        }
    }

    @ViewBuilder
    private func section(_ step: OnboardingStep, healthData: Bool) -> some View {
        switch step {
        case .healthData:
            Section("onboarding.step.health") { ConsentCard(model: consents, purpose: .health_data) }
        case .body:
            Section("onboarding.step.body") {
                DatePicker(
                    "profile.birthDate",
                    selection: Binding(get: { answers.birthDate ?? .now }, set: { answers.birthDate = $0 }),
                    in: ...Date.now, displayedComponents: .date)
                Picker("profile.sex", selection: $answers.sex) {
                    Text("profile.unset").tag(Optional<ProfileSex>.none)
                    Text("profile.sex.female").tag(Optional(ProfileSex.female))
                    Text("profile.sex.male").tag(Optional(ProfileSex.male))
                }
                TextField("profile.height", value: $answers.heightCm, format: .number)
                    .keyboardType(.decimalPad)
                    .disabled(!healthData)
                if !healthData { Text("onboarding.heightNeedsConsent").font(.footnote).foregroundStyle(Palette.muted) }
                ForEach(ProfileGoal.allCases, id: \.self) { goal in
                    Toggle(
                        isOn: Binding(
                            get: { answers.goals.contains(goal) },
                            set: { if $0 { answers.goals.insert(goal) } else { answers.goals.remove(goal) } })
                    ) { goal.label }
                }
            }
        case .healthKit:
            // Asked for with HealthKit import (task 1.3a); `healthKitAvailable` is false until then.
            EmptyView()
        case .ai:
            Section("onboarding.step.ai") {
                ConsentCard(model: consents, purpose: .ai_nutrition)
                ConsentCard(model: consents, purpose: .ai_coach)
            }
        }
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
