import EnduvaKit
import SwiftUI

/// The nutrition diary's day: targets, meals with their entries, water and totals. Lives in a `NavigationStack`.
/// Everything works offline; only the targets and the catalog search need a connection.
struct NutritionView: View {
    /// A meal to add food to, for the picker sheet.
    struct MealPick: Identifiable {
        let meal: DiaryMeal
        var id: String { meal.rawValue }
    }

    let model: NutritionModel
    /// AI meal recognition; nil hides it.
    var recognition: RecognitionCenter?
    /// The consent screen the hint opens; nil shows the hint without a link (fixtures).
    var consentScreen: (() -> AnyView)?

    @State private var adding: MealPick?
    @State private var editing: SyncItem<DiaryEntryData>?
    @State private var loggingWeight = false
    @State private var recognizing: RecognitionLaunch?
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        CardPage {
            dayHeader
            if model.consentRequired { consentHint }
            targetsCard
            if model.failed { NoteBox(text: "nutrition.failed") }
            ForEach(model.notices) { notice in noticeCard(notice) }
            ForEach(NutritionFormat.meals, id: \.self) { meal in mealCard(meal) }
            if let recognition { RecognitionQueueCard(center: recognition) { recognizing = .init(request: $0) } }
            waterCard
            if model.pending > 0 {
                Label("nutrition.pending \(model.pending)", systemImage: "icloud.and.arrow.up")
                    .font(.footnote).foregroundStyle(Palette.muted).accessibilityIdentifier("nutrition.pending")
            }
        }
        .navigationTitle(Text("tab.nutrition"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    loggingWeight = true
                } label: {
                    weightLabel
                }
                .accessibilityIdentifier("nutrition.weight.open")
            }
            if recognition != nil {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        recognizing = .init(request: nil)
                    } label: {
                        Label("recognition.open", systemImage: "sparkles")
                    }
                    .accessibilityIdentifier("recognition.open")
                }
            }
        }
        .sheet(item: $adding) { pick in FoodPickerView(model: model, meal: pick.meal) }
        .sheet(item: $editing) { entry in EntryEditView(model: model, entry: entry) }
        .sheet(isPresented: $loggingWeight) { WeightSheet(model: model) }
        .sheet(item: $recognizing) { launch in
            if let recognition { RecognitionSheet(center: recognition, date: model.date, request: launch.request) }
        }
        // Queued recognitions go once the device is online again.
        .task {
            await recognition?.load()
            await recognition?.sendQueued()
            for await _ in NetworkPath.reconnects() { await recognition?.sendQueued() }
        }
        .refreshable { await model.refresh() }
        .task {
            await model.load()
            await model.refresh()
        }
        // Sends the outbox as soon as the connection is back, and whenever the app returns to the foreground.
        .task {
            for await _ in NetworkPath.reconnects() { await model.refresh() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await model.refresh() } }
        }
    }

    /// A change the server didn't take: the diary shows the server's version now.
    private func noticeCard(_ notice: SyncNotice) -> some View {
        FjordCard(spacing: 8) {
            Label("nutrition.notice.title", systemImage: "exclamationmark.arrow.triangle.2.circlepath")
                .font(.headline)
            Text(Self.noticeText(notice.kind)).font(.subheadline).foregroundStyle(Palette.muted)
            Button("nutrition.notice.dismiss") { Task { await model.dismiss(notice) } }
                .buttonStyle(.fjordSecondary).accessibilityIdentifier("nutrition.notice.dismiss")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("nutrition.notice")
    }

    static func noticeText(_ kind: SyncNotice.Kind) -> LocalizedStringKey {
        switch kind {
        case .conflict: "nutrition.notice.conflict"
        case .gone: "nutrition.notice.gone"
        case .rejected(let reason) where reason == "consent_required": "nutrition.notice.consent"
        case .rejected: "nutrition.notice.rejected"
        case .expired: "nutrition.notice.expired"
        }
    }

    /// "Log weight", with the latest weight next to the scale when there is one.
    @ViewBuilder
    private var weightLabel: some View {
        if let metric = model.latestWeight {
            let weight = BodyFormat.weight(kg: metric.value)
            Label {
                Text(verbatim: weight)
            } icon: {
                Image(systemName: "scalemass")
            }
            .labelStyle(.titleAndIcon)
            .accessibilityLabel(Text("nutrition.weight.log.current \(weight)"))
        } else {
            Label("nutrition.weight.log", systemImage: "scalemass")
        }
    }

    private var dayHeader: some View {
        HStack {
            Button {
                Task { await model.move(by: -1) }
            } label: {
                Image(systemName: "chevron.left").frame(width: 44, height: 44)
            }
            .accessibilityLabel(Text("nutrition.day.previous")).accessibilityIdentifier("nutrition.day.previous")
            Spacer()
            VStack(spacing: 2) {
                Text(verbatim: NutritionFormat.day(model.date)).font(.manrope(18, relativeTo: .headline))
                    .accessibilityIdentifier("nutrition.day")
                if !model.isToday {
                    Button("nutrition.day.today") { Task { await model.show(model.diary.today) } }.font(.footnote)
                }
            }
            Spacer()
            Button {
                Task { await model.move(by: 1) }
            } label: {
                Image(systemName: "chevron.right").frame(width: 44, height: 44)
            }
            .accessibilityLabel(Text("nutrition.day.next")).accessibilityIdentifier("nutrition.day.next")
        }
    }

    @ViewBuilder private var consentHint: some View {
        FjordCard(spacing: 8) {
            Label("nutrition.consent.title", systemImage: "lock.shield").font(.headline)
            Text("nutrition.consent.text").font(.subheadline).foregroundStyle(Palette.muted)
            if let consentScreen {
                NavigationLink("nutrition.consent.open") { consentScreen() }
                    .buttonStyle(.fjordSecondary).accessibilityIdentifier("nutrition.consent.open")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("nutrition.consent")
    }

    private var targetsCard: some View {
        FjordCard(spacing: 12) {
            let totals = model.day.totals
            switch model.targets {
            case .loading:
                summary(totals, target: nil)
                ProgressView()
            case .unavailable:
                summary(totals, target: nil)
                Text("nutrition.targets.unavailable").font(.footnote).foregroundStyle(Palette.muted)
            case .loaded(let targets):
                summary(totals, target: targets.target)
                if targets.target == nil { missing(targets.missing) }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("nutrition.targets")
    }

    @ViewBuilder
    private func summary(_ totals: DiaryNutrients, target: DailyNutritionTarget?) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(verbatim: NutritionFormat.kcal(totals.energyKcal)).font(.manrope(28, relativeTo: .title))
                .accessibilityIdentifier("nutrition.total.kcal")
            if let target {
                Text("nutrition.targets.of \(NutritionFormat.kcal(Double(target.totalKcal)))")
                    .foregroundStyle(Palette.muted).accessibilityIdentifier("nutrition.target.kcal")
            } else {
                Text(verbatim: "kcal").foregroundStyle(Palette.muted)
            }
        }
        if let target {
            ProgressView(
                value: min(totals.energyKcal ?? 0, Double(target.totalKcal)), total: Double(max(target.totalKcal, 1)))
        }
        HStack {
            macro("nutrition.protein", totals.protein, target: target?.proteinG)
            macro("nutrition.carbs", totals.carbohydrate, target: target?.carbsG)
            macro("nutrition.fat", totals.fat, target: target?.fatG)
        }
    }

    private func macro(_ title: LocalizedStringKey, _ value: Double?, target: Int?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.caption).foregroundStyle(Palette.muted)
            if let target {
                Text(verbatim: "\(NutritionFormat.amount(value)) / \(target) g").font(.subheadline)
            } else {
                Text(verbatim: "\(NutritionFormat.amount(value)) g").font(.subheadline)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// What the targets lack: a weight can be logged here, the rest is set in the profile.
    @ViewBuilder private func missing(_ inputs: [NutritionTargetInput]) -> some View {
        if inputs.contains(.weight) {
            Text("nutrition.targets.missingWeight").font(.footnote).foregroundStyle(Palette.muted)
            Button("nutrition.weight.log") { loggingWeight = true }
                .buttonStyle(.fjordSecondary).accessibilityIdentifier("nutrition.targets.logWeight")
        }
        if inputs.contains(where: { $0 != .weight }) {
            Text("nutrition.targets.missingProfile").font(.footnote).foregroundStyle(Palette.muted)
        }
    }

    private func mealCard(_ meal: DiaryMeal) -> some View {
        let entries = model.day.entries(of: meal)
        return FjordCard(spacing: 8) {
            HStack {
                CardTitle(text: NutritionFormat.meal(meal))
                Spacer()
                Text("nutrition.kcal \(NutritionFormat.kcal(model.day.totals(of: meal).energyKcal))")
                    .font(.subheadline).foregroundStyle(Palette.muted)
            }
            ForEach(entries) { entry in
                Button {
                    editing = entry
                } label: {
                    EntryRow(entry: entry.payload, pending: entry.pending)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("nutrition.entry")
            }
            Button {
                adding = MealPick(meal: meal)
            } label: {
                Label("nutrition.addFood", systemImage: "plus").frame(
                    maxWidth: .infinity, minHeight: 44, alignment: .leading)
            }
            .accessibilityIdentifier("nutrition.add.\(meal.rawValue)")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("nutrition.meal.\(meal.rawValue)")
    }

    private var waterCard: some View {
        FjordCard(spacing: 8) {
            HStack {
                CardTitle(text: "nutrition.water")
                Spacer()
                Text(verbatim: "\(NutritionFormat.amount(model.day.waterMl)) ml").font(.subheadline)
                    .accessibilityIdentifier("nutrition.water.total")
            }
            HStack {
                ForEach([250.0, 500.0], id: \.self) { ml in
                    Button {
                        Task { await model.addWater(ml: ml) }
                    } label: {
                        Text(verbatim: "+\(Int(ml)) ml")
                    }
                    .buttonStyle(.fjordSecondary).accessibilityIdentifier("nutrition.water.add\(Int(ml))")
                }
                if let last = model.day.water.last {
                    Button {
                        Task { await model.deleteWater(last.id) }
                    } label: {
                        Image(systemName: "arrow.uturn.backward")
                    }
                    .buttonStyle(.fjordSecondary).frame(width: 64)
                    .accessibilityLabel(Text("nutrition.water.undo")).accessibilityIdentifier("nutrition.water.undo")
                }
            }
        }
    }
}

/// One logged food or quick-add: name, portion and energy.
struct EntryRow: View {
    let entry: DiaryEntryData
    var pending = false

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                if let name = entry.name {
                    Text(verbatim: name).foregroundStyle(Palette.text)
                } else {
                    Text("nutrition.quickAdd").foregroundStyle(Palette.text)
                }
                if let portion = NutritionFormat.portion(entry) {
                    Text(verbatim: portion).font(.caption).foregroundStyle(Palette.muted)
                }
            }
            Spacer()
            if pending {
                Image(systemName: "icloud.and.arrow.up").font(.caption).foregroundStyle(Palette.muted)
                    .accessibilityLabel(Text("nutrition.entry.pending"))
            }
            Text("nutrition.kcal \(NutritionFormat.kcal(entry.nutrients.energyKcal))").font(.subheadline)
        }
        .frame(minHeight: 44)
        .contentShape(.rect)
    }
}
