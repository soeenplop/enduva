import EnduvaAPIClient
import EnduvaKit
import SwiftUI

/// The weekly summary (task 4.7), like the web's weekly review: what stood out, then the week's training and nutrition
/// numbers, with steps to the previous and next week. Starts at the last complete week.
struct WeeklySummaryView: View {
    typealias Fetch = @MainActor (_ week: String?) async throws -> WeeklySummaryReport

    enum LoadState {
        case loading
        case loaded(WeeklySummaryReport)
        case failed
        /// No active `health_data` consent: the server hides the summary.
        case consentRequired
    }

    let fetch: Fetch
    var consents: ConsentsModel?

    /// The week asked for; nil for the last complete week.
    @State private var week: String?
    @State private var state = LoadState.loading
    @State private var retries = 0

    var body: some View {
        CardPage {
            PageTitle(text: "weeklySummary.title")
            switch state {
            case .loading:
                FjordCard { ProgressView().frame(maxWidth: .infinity) }
            case .failed:
                FjordCard(spacing: 8) {
                    Text("weeklySummary.failed").font(.subheadline).foregroundStyle(Palette.muted)
                    Button("trainingLoad.retry") { retries += 1 }
                        .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
                }
            case .consentRequired:
                FjordCard(spacing: 8) {
                    HealthDataConsentHint(text: "weeklySummary.consentRequired", consents: consents)
                }
            case .loaded(let summary):
                weekNavigation(summary)
                if !summary.complete {
                    Text("weeklySummary.inProgress").font(.subheadline).foregroundStyle(Palette.muted)
                }
                WeeklySummaryHighlights(highlights: WeeklySummaryHighlight.known(summary.highlights))
                WeeklySummaryTrainingCard(training: summary.training)
                WeeklySummaryNutritionCard(nutrition: summary.nutrition)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task(id: "\(week ?? "latest")-\(retries)") { await load() }
        .accessibilityIdentifier("weeklySummary.view")
    }

    private func weekNavigation(_ summary: WeeklySummaryReport) -> some View {
        HStack(spacing: 8) {
            step(
                APIWeeklySummarySource.neighbourWeek(summary.weekStart, weeks: -1),
                label: "weeklySummary.previous", systemImage: "chevron.left")
            Text(Self.range(summary)).font(.headline).frame(maxWidth: .infinity)
            step(
                APIWeeklySummarySource.nextWeek(summary.weekStart, complete: summary.complete),
                label: "weeklySummary.next", systemImage: "chevron.right")
        }
    }

    /// A step to `target`; hidden without one (from the running week on), keeping its room so the range stays put.
    private func step(_ target: String?, label: LocalizedStringKey, systemImage: String) -> some View {
        Button {
            week = target
        } label: {
            Label(label, systemImage: systemImage).labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
        }
        .buttonStyle(.bordered)
        .opacity(target == nil ? 0 : 1)
        .disabled(target == nil)
        .accessibilityHidden(target == nil)
    }

    /// "2 Nov – 8 Nov 2026" in the app's language.
    static func range(_ summary: WeeklySummaryReport) -> String {
        let utc = TimeZone.gmt
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = utc
        guard let start = TrainingLoadShaping.day(summary.weekStart, calendar: calendar),
            let end = TrainingLoadShaping.day(summary.weekEnd, calendar: calendar)
        else { return summary.weekStart }
        let day = Date.FormatStyle(timeZone: utc).day().month(.abbreviated)
        return "\(start.formatted(day)) – \(end.formatted(day.year()))"
    }

    private func load() async {
        if case .loaded = state {} else { state = .loading }
        do {
            let summary = try await fetch(week)
            guard !Task.isCancelled else { return }
            state = .loaded(summary)
        } catch let error as WeeklySummaryUnavailable where error.consentRequired {
            if !Task.isCancelled { state = .consentRequired }
        } catch {
            if !(Task.isCancelled || error is CancellationError) { state = .failed }
        }
    }
}

private struct WeeklySummaryHighlights: View {
    let highlights: [WeeklySummaryHighlight]

    var body: some View {
        if !highlights.isEmpty {
            FjordCard(spacing: 8) {
                Eyebrow(text: "weeklySummary.highlights")
                ForEach(highlights, id: \.self) { highlight in
                    Label(highlight.text, systemImage: "star.fill").font(.subheadline)
                }
            }
        }
    }
}

extension WeeklySummaryHighlight {
    var text: LocalizedStringKey {
        switch self {
        case .planComplete: "weeklySummary.highlight.planComplete"
        case .planMissed: "weeklySummary.highlight.planMissed"
        case .noTraining: "weeklySummary.highlight.noTraining"
        case .highRpe: "weeklySummary.highlight.highRpe"
        case .kcalOnTarget: "weeklySummary.highlight.kcalOnTarget"
        case .kcalAboveTarget: "weeklySummary.highlight.kcalAboveTarget"
        case .kcalBelowTarget: "weeklySummary.highlight.kcalBelowTarget"
        case .proteinLow: "weeklySummary.highlight.proteinLow"
        case .fewDaysLogged: "weeklySummary.highlight.fewDaysLogged"
        case .noNutrition: "weeklySummary.highlight.noNutrition"
        }
    }
}

/// "5 h 30 min", or "42 min" under an hour.
private func hours(_ seconds: Double) -> String {
    Duration.seconds(seconds.rounded()).formatted(.units(allowed: [.hours, .minutes], width: .abbreviated))
}

private func number(_ value: Double, digits: Int = 0) -> String {
    value.formatted(.number.precision(.fractionLength(digits)))
}

private struct SummaryStat: View {
    let label: LocalizedStringKey
    let value: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
            Text(value).font(.headline).monospacedDigit()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

private struct WeeklySummaryTrainingCard: View {
    let training: WeeklySummaryReport.trainingPayload

    var body: some View {
        FjordCard(spacing: 8) {
            Eyebrow(text: "weeklySummary.training")
            if let plan = training.plan {
                Text("weeklySummary.plan \(plan.done) \(plan.planned) \(plan.completionPercent)").font(.subheadline)
                if plan.skipped > 0 {
                    Text("weeklySummary.planSkipped \(plan.skipped)").font(.subheadline).foregroundStyle(Palette.muted)
                }
            } else {
                Text("weeklySummary.noPlan").font(.subheadline).foregroundStyle(Palette.muted)
            }
            HStack(alignment: .top) {
                SummaryStat(label: "weeklySummary.sessions", value: "\(training.sessions)")
                SummaryStat(label: "weeklySummary.time", value: hours(training.durationS))
            }
            HStack(alignment: .top) {
                let unit = TrainingLoadScale(apiValue: training.loadModel).unitName
                SummaryStat(
                    label: "weeklySummary.distance", value: ActivityFormat.distance(training.distanceM, sport: .run))
                SummaryStat(
                    label: "weeklySummary.load",
                    value: training.load.map { "\(number($0)) \(unit)" } ?? "—")
            }
            if training.unscoredSessions > 0 {
                Text("weeklySummary.unscored \(training.unscoredSessions)").font(.caption).foregroundStyle(
                    Palette.muted)
            }
            if let rpe = training.averageRpe {
                Text("weeklySummary.rpe \(number(rpe, digits: 1)) \(training.rpeRatings)").font(.subheadline)
            }
            ForEach(training.sports, id: \.sport) { sport in
                let known = ActivitySport(rawValue: sport.sport)
                let name = known?.label ?? Text(verbatim: sport.sport)
                let distance = ActivityFormat.distance(sport.distanceM, sport: known ?? .other)
                Text("weeklySummary.sport \(name) \(sport.sessions) \(hours(sport.durationS)) \(distance)")
                    .font(.subheadline)
            }
            if training.strength.workouts > 0 {
                let strength = training.strength
                let volume = Measurement(value: strength.volumeKg.rounded(), unit: UnitMass.kilograms)
                    .formatted(.measurement(width: .abbreviated, usage: .asProvided))
                Text(
                    "weeklySummary.strength \(strength.workouts) \(hours(strength.durationS)) \(strength.workingSets) \(volume)"
                )
                .font(.subheadline)
            }
            if let fitness = training.fitness {
                let tsb = fitness.tsb.formatted(.number.precision(.fractionLength(1)).sign(strategy: .always()))
                Group {
                    if let change = fitness.ctlChange {
                        let delta = change.formatted(.number.precision(.fractionLength(1)).sign(strategy: .always()))
                        Text("weeklySummary.fitnessChange \(number(fitness.ctl, digits: 1)) \(delta) \(tsb)")
                    } else {
                        Text("weeklySummary.fitness \(number(fitness.ctl, digits: 1)) \(tsb)")
                    }
                }
                .font(.caption).foregroundStyle(Palette.muted)
            }
        }
        .accessibilityIdentifier("weeklySummary.training")
    }
}

private struct WeeklySummaryNutritionCard: View {
    let nutrition: WeeklySummaryReport.nutritionPayload

    var body: some View {
        FjordCard(spacing: 8) {
            Eyebrow(text: "weeklySummary.nutrition")
            Text("weeklySummary.daysLogged \(nutrition.daysLogged)").font(.subheadline)
            if let intake = nutrition.averageIntake {
                let target = nutrition.averageTarget
                Group {
                    if target == nil {
                        Text("weeklySummary.averageIntake")
                    } else {
                        Text("weeklySummary.averageIntakeTarget")
                    }
                }
                .font(.caption).foregroundStyle(Palette.muted)
                HStack(alignment: .top) {
                    SummaryStat(label: "weeklySummary.energy", value: value(intake.kcal, target?.kcal, unit: "kcal"))
                    SummaryStat(
                        label: "weeklySummary.protein", value: value(intake.proteinG, target?.proteinG, unit: "g"))
                }
                HStack(alignment: .top) {
                    SummaryStat(label: "weeklySummary.carbs", value: value(intake.carbsG, target?.carbsG, unit: "g"))
                    SummaryStat(label: "weeklySummary.fat", value: value(intake.fatG, target?.fatG, unit: "g"))
                }
                if nutrition.daysWithTarget == 0 {
                    Text("weeklySummary.noTarget").font(.caption).foregroundStyle(Palette.muted)
                } else {
                    Text("weeklySummary.daysOnTarget \(nutrition.daysOnTarget) \(nutrition.daysWithTarget)")
                        .font(.subheadline)
                }
            }
        }
        .accessibilityIdentifier("weeklySummary.nutrition")
    }

    private func value(_ intake: Double, _ target: Double?, unit: String) -> String {
        let shown = "\(number(intake)) \(unit)"
        return target.map { "\(shown) / \(number($0)) \(unit)" } ?? shown
    }
}

/// The Training tab's way into the weekly summary.
struct WeeklySummaryLinkCard<Destination: View>: View {
    @ViewBuilder let destination: () -> Destination

    var body: some View {
        NavigationLink {
            destination()
        } label: {
            FjordCard(spacing: 8) {
                HStack(spacing: 16) {
                    IconTile(systemName: "checkmark.seal")
                    VStack(alignment: .leading, spacing: 4) {
                        CardTitle(text: "weeklySummary.title")
                        Text("weeklySummary.card.text").font(.subheadline).foregroundStyle(Palette.muted)
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(Palette.muted)
                        .accessibilityHidden(true)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("weeklySummary.card")
    }
}
