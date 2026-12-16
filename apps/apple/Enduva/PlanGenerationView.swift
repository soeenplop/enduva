import EnduvaKit
import SwiftUI

/// "Create plan" (#652): the choices for an AI plan, then the generated plan by week to keep, or to discard and try
/// again. The API saves the plan as a draft (#695) that only this sheet shows until it is kept, so the sheet can be
/// closed at any time; on the next visit it offers to continue with the draft or discard it.
struct PlanGenerationView: View {
    @State private var model: PlanGenerationModel
    let consents: ConsentsModel?
    let keep: (GeneratedPlan) -> Void
    @Environment(\.dismiss) private var dismiss

    init(model: PlanGenerationModel, consents: ConsentsModel?, keep: @escaping (GeneratedPlan) -> Void) {
        _model = State(initialValue: model)
        self.consents = consents
        self.keep = keep
    }

    var body: some View {
        NavigationStack {
            CardPage {
                if case .resume(let draft, let discarding) = model.phase {
                    resumeCard(draft, discarding: discarding)
                } else if let plan = model.plan {
                    PlanDraftView(plan: plan)
                    actions(plan)
                } else {
                    Text("plan.create.intro").font(.subheadline).foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    PlanChoicesForm(choices: $model.choices).disabled(model.isBusy)
                    generateCard
                }
            }
            .navigationTitle(Text("plan.create.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("plan.create.cancel") { dismiss() }.disabled(model.isBusy)
                        .accessibilityIdentifier("plan.create.cancel")
                }
            }
        }
        .interactiveDismissDisabled(model.isBusy)
        .task { await model.load() }
    }

    private func resumeCard(_ draft: GeneratedPlan, discarding: Bool) -> some View {
        FjordCard(spacing: 8) {
            CardTitle(text: "plan.create.resume.title")
            Text("plan.create.resume.text \(draft.name)").font(.subheadline).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("plan.create.resume")
            Button("plan.create.resume.continue") { model.continueDraft() }
                .buttonStyle(.fjordPrimary)
                .accessibilityIdentifier("plan.create.resume.continue")
            Button("plan.create.discard") { Task { await model.discard() } }
                .buttonStyle(.fjordSecondary)
                .accessibilityIdentifier("plan.create.resume.discard")
            if model.discardFailed {
                Text("plan.create.discardFailed").font(.footnote).foregroundStyle(Palette.danger)
            }
            if discarding {
                discardingRow
            }
        }
        .disabled(model.isBusy)
    }

    private var generateCard: some View {
        FjordCard(spacing: 8) {
            Button("plan.create.generate") { Task { await model.generate() } }
                .buttonStyle(.fjordPrimary)
                .disabled(!model.canGenerate)
                .accessibilityIdentifier("plan.create.generate")
            if model.phase == .generating {
                HStack(spacing: 8) {
                    ProgressView()
                    Text("plan.create.pending").font(.footnote).foregroundStyle(Palette.muted)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("plan.create.pending")
            }
            if let problem = model.problem {
                Text(Self.text(problem)).font(.footnote).foregroundStyle(Palette.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("plan.create.problem")
                if problem == .consentRequired || problem == .healthConsentRequired, let consents {
                    NavigationLink("analysis.consentLink") { ConsentsView(model: consents) }
                        .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
                        .accessibilityIdentifier("plan.create.consentLink")
                }
            }
        }
    }

    private func actions(_ plan: GeneratedPlan) -> some View {
        FjordCard(spacing: 8) {
            Text("plan.create.draftNote").font(.footnote).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            Text("plan.create.note").font(.footnote).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            Button("plan.create.keep") {
                Task {
                    guard let kept = await model.keep() else { return }
                    keep(kept)
                    dismiss()
                }
            }
            .buttonStyle(.fjordPrimary)
            .accessibilityIdentifier("plan.create.keep")
            Button("plan.create.retry") { Task { await model.retry() } }
                .buttonStyle(.fjordSecondary)
                .accessibilityIdentifier("plan.create.retry")
            Button("plan.create.discard") { Task { await model.discard() } }
                .buttonStyle(.fjordSecondary)
                .accessibilityIdentifier("plan.create.discard")
            if model.discardFailed {
                Text("plan.create.discardFailed").font(.footnote).foregroundStyle(Palette.danger)
            }
            if model.keepFailed {
                Text("plan.create.keepFailed").font(.footnote).foregroundStyle(Palette.danger)
                    .accessibilityIdentifier("plan.create.keepFailed")
            }
            if case .keeping = model.phase {
                HStack(spacing: 8) {
                    ProgressView()
                    Text("plan.create.keeping").font(.footnote).foregroundStyle(Palette.muted)
                }
                .accessibilityElement(children: .combine)
            }
            if case .discarding = model.phase {
                discardingRow
            }
        }
        .disabled(model.isBusy)
    }

    private var discardingRow: some View {
        HStack(spacing: 8) {
            ProgressView()
            Text("plan.create.discarding").font(.footnote).foregroundStyle(Palette.muted)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("plan.create.discarding")
    }

    static func text(_ problem: PlanGenerationProblem) -> LocalizedStringKey {
        switch problem {
        case .consentRequired: "plan.create.consentRequired"
        case .healthConsentRequired: "plan.create.healthConsentRequired"
        case .quotaExceeded: "analysis.quotaExceeded"
        case .notConfigured: "plan.create.notConfigured"
        case .busy: "plan.create.busy"
        case .invalidOutput: "plan.create.invalidOutput"
        case .unavailable: "plan.create.failed"
        }
    }
}

/// The choices: focus, sports, experience, start, length, days and hours per week, and an optional goal.
private struct PlanChoicesForm: View {
    @Binding var choices: PlanChoices
    private let sports: [PlanChoices.Sport] = [.run, .ride, .hike, .swim_pool, .swim_open_water]

    var body: some View {
        FjordCard(spacing: 12) {
            Picker("plan.create.focus", selection: Binding(get: { choices.focus }, set: { choices.setFocus($0) })) {
                Text("plan.create.focus.endurance").tag(PlanChoices.Focus.endurance)
                Text("plan.create.focus.strength").tag(PlanChoices.Focus.strength)
                Text("plan.create.focus.hybrid").tag(PlanChoices.Focus.hybrid)
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("plan.create.focus")
            if choices.focus != .strength {
                Text("plan.create.sports").font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text)
                ForEach(sports, id: \.self) { sport in
                    Toggle(isOn: chosen(sport)) {
                        ActivitySport(rawValue: sport.rawValue)?.label ?? Text(verbatim: sport.rawValue)
                    }
                    .disabled(!choices.sports.contains(sport) && choices.sports.count >= PlanChoices.maxSports)
                    .accessibilityIdentifier("plan.create.sport.\(sport.rawValue)")
                }
                if choices.sports.isEmpty {
                    Text("plan.create.sportsRequired").font(.footnote).foregroundStyle(Palette.danger)
                }
            }
            Picker("plan.create.experience", selection: $choices.experience) {
                Text("plan.create.experience.beginner").tag(PlanChoices.Experience.beginner)
                Text("plan.create.experience.intermediate").tag(PlanChoices.Experience.intermediate)
                Text("plan.create.experience.advanced").tag(PlanChoices.Experience.advanced)
            }
            // The picker works in UTC, as the plan's days do, so no time zone shifts the chosen day.
            DatePicker("plan.create.start", selection: startDate, displayedComponents: .date)
                .environment(\.timeZone, .gmt)
                .accessibilityIdentifier("plan.create.start")
            Stepper(value: $choices.weeks, in: 1...PlanChoices.maxWeeks) {
                Text("plan.create.weeks \(choices.weeks)")
            }
            .accessibilityIdentifier("plan.create.weeks")
            Stepper(value: $choices.daysPerWeek, in: 1...6) {
                Text("plan.create.days \(choices.daysPerWeek)")
            }
            .accessibilityIdentifier("plan.create.days")
            Stepper(value: $choices.hoursPerWeek, in: PlanChoices.hours, step: 0.5) {
                Text("plan.create.hours \(choices.hoursPerWeek.formatted(.number.precision(.fractionLength(0...1))))")
            }
            .accessibilityIdentifier("plan.create.hours")
            TextField("plan.create.goal", text: $choices.goal, axis: .vertical)
                .lineLimit(1...3)
                .accessibilityIdentifier("plan.create.goal")
            HStack(alignment: .firstTextBaseline) {
                Text("plan.create.goalHint").font(.footnote).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer()
                Text("plan.create.goalCount \(choices.goal.utf16.count) \(PlanChoices.maxGoalLength)")
                    .font(.footnote.monospacedDigit()).foregroundStyle(Palette.muted)
                    .accessibilityIdentifier("plan.create.goalCount")
            }
        }
    }

    private func chosen(_ sport: PlanChoices.Sport) -> Binding<Bool> {
        Binding(get: { choices.sports.contains(sport) }, set: { _ in choices.toggle(sport) })
    }

    private var startDate: Binding<Date> {
        Binding(
            get: { PlanDays.date(choices.startDate) ?? .now },
            set: { choices.startDate = PlanDays.day($0) })
    }
}

/// The generated plan by week, each day with its sessions.
private struct PlanDraftView: View {
    let plan: GeneratedPlan

    var body: some View {
        Text(verbatim: plan.name).font(.manrope(24, relativeTo: .title)).foregroundStyle(Palette.text)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("plan.create.name")
        if let goal = plan.goal {
            Text(verbatim: goal).font(.subheadline).foregroundStyle(Palette.muted)
        }
        ForEach(Array(plan.weeks.enumerated()), id: \.offset) { index, week in
            FjordCard(spacing: 8) {
                CardTitle(text: "plan.create.week \(index + 1)")
                ForEach(week, id: \.day) { day in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(verbatim: PlanFormat.shortWeekday(day.day))
                            .font(.footnote.weight(.semibold)).foregroundStyle(Palette.muted)
                            .frame(width: 72, alignment: .leading)
                        VStack(alignment: .leading, spacing: 4) {
                            if day.sessions.isEmpty {
                                Text("plan.day.empty").font(.footnote).foregroundStyle(Palette.muted)
                            }
                            ForEach(day.sessions) { session in
                                HStack(spacing: 6) {
                                    Image(systemName: PlanFormat.icon(session.kind)).foregroundStyle(Palette.primary)
                                        .accessibilityHidden(true)
                                    PlanFormat.name(session).font(.subheadline.weight(.semibold))
                                    if let targets = PlanFormat.targets(session) {
                                        Text(verbatim: targets).font(.footnote).foregroundStyle(Palette.muted)
                                    }
                                }
                                .accessibilityElement(children: .combine)
                            }
                        }
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("plan.create.week.\(index + 1)")
        }
    }
}
