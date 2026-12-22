import EnduvaKit
import SwiftUI

/// The plan calendar (task 4.3): the active plans' sessions of one week, paged by week. An open session can be moved
/// to another day or skipped, a skipped one planned again. Without a plan it shows an empty state. "Create plan" opens
/// AI plan generation (#652); a kept plan opens on its first week.
struct PlanCalendarView: View {
    @State private var model: PlanCalendarModel
    @State private var moving: PlannedSessionItem?
    @State private var creating: PlanGenerationModel?
    private let generation: (() -> PlanGenerationModel)?
    private let consents: ConsentsModel?

    init(model: PlanCalendarModel, generation: (() -> PlanGenerationModel)? = nil, consents: ConsentsModel? = nil) {
        _model = State(initialValue: model)
        self.generation = generation
        self.consents = consents
    }

    var body: some View {
        CardPage {
            PageTitle(text: "plan.title")
            Text("plan.intro").font(.subheadline).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            weekBar
            content
        }
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.load() }
        .task { await model.load() }
        .sheet(item: $moving) { session in
            PlanMoveSheet(session: session) { day in
                moving = nil
                Task { await model.apply(.move(to: day), to: session.id) }
            }
        }
        .sheet(item: $creating) { generation in
            PlanGenerationView(model: generation, consents: consents) { plan in
                Task { await model.show(day: plan.startDate) }
            }
        }
        .toolbar {
            if let generation {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        creating = generation()
                    } label: {
                        Label("plan.create", systemImage: "sparkles")
                    }
                    .accessibilityIdentifier("plan.create")
                }
            }
        }
    }

    private var weekBar: some View {
        HStack(spacing: 8) {
            Button {
                Task { await model.page(by: -1) }
            } label: {
                Label("plan.week.previous", systemImage: "chevron.left").labelStyle(.iconOnly).frame(
                    width: 44, height: 44)
            }
            .accessibilityIdentifier("plan.week.previous")
            Text(verbatim: PlanFormat.range(monday: model.monday))
                .font(.headline).foregroundStyle(Palette.text).frame(maxWidth: .infinity)
                .accessibilityIdentifier("plan.week.range")
            Button {
                Task { await model.page(by: 1) }
            } label: {
                Label("plan.week.next", systemImage: "chevron.right").labelStyle(.iconOnly).frame(width: 44, height: 44)
            }
            .accessibilityIdentifier("plan.week.next")
        }
        .overlay(alignment: .bottom) {
            if model.monday != model.currentMonday {
                Button("plan.week.current") { Task { await model.showCurrentWeek() } }
                    .font(.footnote.weight(.semibold)).offset(y: 20)
                    .accessibilityIdentifier("plan.week.current")
            }
        }
        .padding(.bottom, model.monday != model.currentMonday ? 16 : 0)
    }

    @ViewBuilder private var content: some View {
        switch model.state {
        case .loading:
            FjordCard { ProgressView().frame(maxWidth: .infinity) }
        case .failed:
            FjordCard(spacing: 8) {
                Text("plan.loadFailed").font(.subheadline).foregroundStyle(Palette.muted)
                Button("plan.retry") { Task { await model.load() } }.buttonStyle(.fjordSecondary)
            }
        case .loaded(let week) where !week.hasPlan && week.sessions.isEmpty:
            FjordCard(spacing: 8) {
                CardTitle(text: "plan.empty.title")
                Text("plan.empty.text").font(.subheadline).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("plan.empty")
        case .loaded:
            if model.changeFailed {
                NoteBox(text: "plan.changeFailed").accessibilityIdentifier("plan.changeFailed")
            }
            if case .loaded(let week) = model.state {
                ForEach(week.adaptations) { adaptation in
                    PlanAdaptationNote(adaptation: adaptation)
                }
            }
            ForEach(model.days, id: \.day) { day in
                dayCard(day.day, sessions: day.sessions)
            }
        }
    }

    private func dayCard(_ day: String, sessions: [PlannedSessionItem]) -> some View {
        FjordCard(spacing: 12) {
            HStack {
                Text(verbatim: PlanFormat.day(day)).font(.headline).foregroundStyle(Palette.text)
                    .accessibilityAddTraits(.isHeader)
                if day == PlanDays.localDay(.now, calendar: .current) { StatusBadge(text: "plan.today") }
            }
            if sessions.isEmpty {
                Text("plan.day.empty").font(.subheadline).foregroundStyle(Palette.muted)
            }
            ForEach(sessions) { session in
                PlanSessionRow(
                    session: session, disabled: model.changing != nil,
                    move: { moving = session },
                    change: { change in Task { await model.apply(change, to: session.id) } })
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("plan.day.\(day)")
    }
}

/// Why and how the week was eased (task 4.5): the AI explanation, else the reasons, and the bounds.
private struct PlanAdaptationNote: View {
    let adaptation: PlanWeekAdaptation

    var body: some View {
        FjordCard(spacing: 8) {
            Label("plan.adaptation.title", systemImage: "info.circle").font(.headline).foregroundStyle(Palette.text)
            if let summary = adaptation.summary {
                Text(verbatim: summary).font(.subheadline).foregroundStyle(Palette.text)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                ForEach(Array(adaptation.reasons.enumerated()), id: \.offset) { _, reason in
                    Text(Self.text(reason)).font(.subheadline).foregroundStyle(Palette.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if let zone = adaptation.maxZone {
                Text("plan.adaptation.boundsZone \(adaptation.volumePercent) \(zone)").font(.footnote)
                    .foregroundStyle(Palette.muted)
            } else {
                Text("plan.adaptation.bounds \(adaptation.volumePercent)").font(.footnote)
                    .foregroundStyle(Palette.muted)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("plan.adaptation")
    }

    private static func text(_ reason: PlanWeekAdaptation.Reason) -> LocalizedStringKey {
        switch reason {
        case .missedWeek: "plan.adaptation.reason.missedWeek"
        case .lowCompletion: "plan.adaptation.reason.lowCompletion"
        case .highRPE: "plan.adaptation.reason.highRPE"
        case .highFatigue: "plan.adaptation.reason.highFatigue"
        }
    }
}

/// A session: its icon, name, targets and status, with the actions its status allows.
private struct PlanSessionRow: View {
    let session: PlannedSessionItem
    let disabled: Bool
    let move: () -> Void
    let change: (PlanSessionChange) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                switch session.kind {
                case .strength: FjordPhoto(name: "pillar-strength").frame(width: 68, height: 54)
                case .endurance(.ride): FjordPhoto(name: "pillar-endurance").frame(width: 68, height: 54)
                case .endurance(.run): FjordPhoto(name: "hero-trail-run").frame(width: 68, height: 54)
                default: IconTile(systemName: PlanFormat.icon(session.kind))
                }
                VStack(alignment: .leading, spacing: 2) {
                    PlanFormat.name(session)
                        .font(.body.weight(.semibold))
                        .foregroundStyle(session.status == .skipped ? Palette.muted : Palette.text)
                        .strikethrough(session.status == .skipped)
                    if let targets = PlanFormat.targets(session) {
                        Text(verbatim: targets).font(.footnote).foregroundStyle(Palette.muted)
                    }
                }
                Spacer()
                status
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("plan.session")
            if session.isOpen {
                HStack(spacing: 8) {
                    Button("plan.move", action: move).buttonStyle(.fjordSecondary)
                        .accessibilityIdentifier("plan.move")
                    Button("plan.skip") { change(.skip) }.buttonStyle(.fjordSecondary)
                        .accessibilityIdentifier("plan.skip")
                }
                .disabled(disabled)
            } else if session.status == .skipped {
                Button("plan.unskip") { change(.unskip) }.buttonStyle(.fjordSecondary)
                    .disabled(disabled)
                    .accessibilityIdentifier("plan.unskip")
            }
        }
    }

    @ViewBuilder private var status: some View {
        switch session.status {
        case .done: StatusBadge(text: "plan.status.done")
        case .skipped: StatusBadge(text: "plan.status.skipped", color: Palette.muted)
        case .moved:
            if let original = session.originalDay {
                StatusBadge(text: "plan.status.moved \(PlanFormat.shortDay(original))", color: Palette.muted)
            }
        case .planned, .other: EmptyView()
        }
    }
}

/// Picks the day to move a session to.
private struct PlanMoveSheet: View {
    let session: PlannedSessionItem
    let move: (String) -> Void
    @State private var date: Date
    @Environment(\.dismiss) private var dismiss

    init(session: PlannedSessionItem, move: @escaping (String) -> Void) {
        self.session = session
        self.move = move
        _date = State(initialValue: PlanDays.date(session.day) ?? .now)
    }

    var body: some View {
        NavigationStack {
            Form {
                // The picker works in UTC, as the calendar's days do, so no time zone shifts the chosen day.
                DatePicker("plan.move.day", selection: $date, displayedComponents: .date)
                    .datePickerStyle(.graphical)
                    .environment(\.timeZone, .gmt)
                    .accessibilityIdentifier("plan.move.picker")
            }
            .navigationTitle(Text("plan.move.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("plan.move.cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("plan.move.confirm") { move(PlanDays.day(date)) }
                        .disabled(PlanDays.day(date) == session.day)
                        .accessibilityIdentifier("plan.move.confirm")
                }
            }
        }
        .presentationDetents([.large])
    }
}

/// How the calendar shows days, names and targets.
enum PlanFormat {
    private static func format(_ day: String, _ style: Date.FormatStyle) -> String {
        guard let date = PlanDays.date(day) else { return day }
        var style = style
        style.timeZone = .gmt
        return date.formatted(style)
    }

    /// "Monday, 7 December".
    static func day(_ day: String) -> String {
        format(day, Date.FormatStyle().weekday(.wide).day().month(.wide))
    }

    /// "7 Dec".
    static func shortDay(_ day: String) -> String {
        format(day, Date.FormatStyle().day().month(.abbreviated))
    }

    /// "Mon, 7 Dec".
    static func shortWeekday(_ day: String) -> String {
        format(day, Date.FormatStyle().weekday(.abbreviated).day().month(.abbreviated))
    }

    /// "Mon".
    static func weekday(_ day: String) -> String { format(day, Date.FormatStyle().weekday(.abbreviated)) }

    /// "7 – 13 Dec 2026".
    static func range(monday: String) -> String { range(from: monday, to: PlanDays.add(6, to: monday)) }

    static func range(from first: String, to last: String) -> String {
        "\(shortDay(first)) – \(format(last, Date.FormatStyle().day().month(.abbreviated).year()))"
    }

    static func name(_ session: PlannedSessionItem) -> Text {
        if let title = session.title { return Text(verbatim: title) }
        switch session.kind {
        case .endurance(let sport?): return sport.label
        case .endurance(nil), .other: return Text("plan.kind.other")
        case .strength: return Text("plan.kind.strength")
        case .rest: return Text("plan.kind.rest")
        }
    }

    static func icon(_ kind: PlannedSessionItem.Kind) -> String {
        switch kind {
        case .endurance(.ride?): "figure.outdoor.cycle"
        case .endurance(.hike?): "figure.hiking"
        case .endurance(.swim_pool?), .endurance(.swim_open_water?): "figure.pool.swim"
        case .endurance(.other?): "figure.mixed.cardio"
        case .endurance: "figure.run"
        case .strength: "dumbbell.fill"
        case .rest, .other: "calendar"
        }
    }

    /// "45 min · 10 km"; nil without targets.
    static func targets(_ session: PlannedSessionItem) -> String? {
        var parts: [String] = []
        if let duration = session.durationS {
            parts.append(
                Duration.seconds(duration).formatted(.units(allowed: [.hours, .minutes], width: .abbreviated)))
        }
        if let distance = session.distanceM {
            parts.append(
                Measurement(value: distance / 1000, unit: UnitLength.kilometers)
                    .formatted(
                        .measurement(
                            width: .abbreviated, usage: .asProvided,
                            numberFormatStyle: .number.precision(.fractionLength(0...1)))))
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

/// The Training tab's way into the plan calendar.
struct PlanLinkCard<Destination: View>: View {
    @ViewBuilder let destination: () -> Destination

    var body: some View {
        NavigationLink {
            destination()
        } label: {
            FjordCard(spacing: 8) {
                HStack(spacing: 16) {
                    IconTile(systemName: "calendar")
                    VStack(alignment: .leading, spacing: 4) {
                        CardTitle(text: "plan.title")
                        Text("plan.card.text").font(.subheadline).foregroundStyle(Palette.muted)
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(Palette.muted)
                        .accessibilityHidden(true)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("plan.card")
    }
}
