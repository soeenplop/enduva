import EnduvaAPIClient
import EnduvaKit
import SwiftUI

/// Profile card to switch between Banister's `TRIMP^exp` (default) and `TSS` (`PATCH /v1/me`).
struct LoadModelSettingsCard: View {
    let auth: AuthModel
    let profileID: String
    let etag: String
    let reload: () async -> Void

    private let profile: Profile
    @State private var formula: SettingsAPI.HrMaxFormula
    @State private var selection: TrainingLoadScale
    @State private var saving = false
    @State private var failed = false
    @State private var saved = false
    @State private var retryETag: String?

    init(auth: AuthModel, profile: Profile, etag: String, reload: @escaping () async -> Void) {
        self.auth = auth
        self.profile = profile
        _formula = State(initialValue: SettingsAPI.HrMaxFormula(rawValue: profile.hrMaxFormula ?? "nes") ?? .nes)
        profileID = profile.id
        self.etag = etag
        self.reload = reload
        _selection = State(initialValue: TrainingLoadScale(apiValue: profile.loadModel))
    }

    private func formulaLabel(_ option: SettingsAPI.HrMaxFormula) -> String {
        let years = String(localized: "settings.age")
        let label: String
        let calculate: (Double) -> Double
        switch option {
        case .nes:
            label = "Nes et al. · 211 − 0.64 × \(years)"
            calculate = { age in 211 - 0.64 * age }
        case .tanaka:
            label = "Tanaka, Monahan & Seals · 208 − 0.7 × \(years)"
            calculate = { age in 208 - 0.7 * age }
        case .robergs:
            label = "Robergs & Landwehr · 205.8 − 0.685 × \(years)"
            calculate = { age in 205.8 - 0.685 * age }
        case .haskell:
            label = "Haskell & Fox · 220 − \(years)"
            calculate = { age in 220 - age }
        case .londeree:
            label = "Londeree & Moeschberger · 206.3 − 0.711 × \(years)"
            calculate = { age in 206.3 - 0.711 * age }
        case .miller:
            label = "Miller et al. · 217 − 0.85 × \(years)"
            calculate = { age in 217 - 0.85 * age }
        case .wohlfart:
            label = "Wohlfart & Farazdaghi · 203.7 / (1 + exp(0.033 × (\(years) − 104.3)))"
            calculate = { age in 203.7 / (1 + exp(0.033 * (age - 104.3))) }
        case .observed: return String(localized: "settings.observed")
        }
        let calendar = Calendar(identifier: .gregorian)
        guard let parts = profile.birthDate?.split(separator: "-").compactMap({ Int($0) }), parts.count == 3,
            let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])),
            let yearsOld = calendar.dateComponents([.year], from: date, to: Date()).year
        else { return label }
        return label + " · \(Int(calculate(Double(yearsOld)).rounded())) bpm"
    }

    var body: some View {
        FjordCard(spacing: 12) {
            CardTitle(text: "profile.loadModel.title")
            Picker("profile.loadModel", selection: $selection) {
                Text("profile.loadModel.trimp").tag(TrainingLoadScale.trimp)
                Text("profile.loadModel.tss").tag(TrainingLoadScale.tss)
            }
            .pickerStyle(.menu)
            Text("profile.loadModel.hint").font(.footnote).foregroundStyle(Palette.muted)
            Picker("settings.formula", selection: $formula) {
                ForEach(SettingsAPI.HrMaxFormula.allCases, id: \.self) { option in
                    Text(verbatim: formulaLabel(option)).tag(option)
                }
            }.pickerStyle(.navigationLink)
            Text("settings.formulaHint").font(.footnote).foregroundStyle(Palette.muted)
            if saved {
                Text("profile.loadModel.saved").font(.footnote).foregroundStyle(Palette.primary)
            }
            if failed {
                (retryETag == nil ? Text("foodPref.error") : Text("foodPref.conflict"))
                    .font(.footnote).foregroundStyle(Palette.danger)
            }
            Button("profile.loadModel.save") {
                saving = true
                saved = false
                Task {
                    var patch = ProfileUpdate()
                    if selection != TrainingLoadScale(apiValue: profile.loadModel) {
                        patch.loadModel = selection == .tss ? .tss : .trimp
                    }
                    if formula.rawValue != (profile.hrMaxFormula ?? "nes") { patch.hrMaxFormula = formula }
                    let outcome = await auth.updateProfile(patch, etag: retryETag ?? etag)
                    failed = outcome != .saved
                    saved = outcome == .saved
                    if outcome == .conflict, case .loaded(let current, let latest) = await auth.loadProfile(),
                        current.id == profileID
                    {
                        retryETag = latest
                    }
                    if outcome == .saved { await reload() }
                    saving = false
                }
            }
            .buttonStyle(.fjordSecondary)
            .disabled(
                selection == TrainingLoadScale(apiValue: profile.loadModel)
                    && formula.rawValue == (profile.hrMaxFormula ?? "nes"))
        }
        .font(.subheadline)
        .disabled(saving)
        .accessibilityIdentifier("profile.loadModel.card")
    }
}

/// Profile card opening the training thresholds and heart-rate zones settings screen.
struct ThresholdsLinkCard: View {
    let auth: AuthModel
    let consents: ConsentsModel

    var body: some View {
        FjordCard(spacing: 8) {
            CardTitle(text: "thresholds.title")
            Text("thresholds.intro").font(.footnote).foregroundStyle(Palette.muted)
            NavigationLink {
                ThresholdsSettingsView(auth: auth, consents: consents)
            } label: {
                HStack {
                    Text("thresholds.open").font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text)
                    Spacer()
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Palette.muted)
                        .accessibilityHidden(true)
                }
                .contentShape(.rect)
            }
        }
        .accessibilityIdentifier("profile.thresholds.card")
    }
}

/// Views and edits user thresholds and custom 5-zone heart-rate boundaries (`GET/PUT/DELETE /v1/me/thresholds`).
struct ThresholdsSettingsView: View {
    enum ViewState: Equatable {
        case loading
        case loaded(ThresholdsSnapshot)
        case consentRequired
        case unavailable
    }

    enum Feedback: Equatable { case saved, deleted, invalid, failed }

    let auth: AuthModel
    let consents: ConsentsModel

    @State private var state = ViewState.loading
    @State private var draft = ThresholdOverrideDraft(
        validFrom: TrainingLoadShaping.apiDay(.now, calendar: .current))
    @State private var validFromDate = Date.now
    @State private var busy = false
    @State private var feedback: Feedback?

    var body: some View {
        CardPage {
            PageTitle(text: "thresholds.title")
            Text("thresholds.intro").font(.subheadline).foregroundStyle(Palette.muted)
            switch state {
            case .loading:
                FjordCard { ProgressView().frame(maxWidth: .infinity) }
            case .consentRequired:
                FjordCard { HealthDataConsentHint(text: "thresholds.consentRequired", consents: consents) }
            case .unavailable:
                FjordCard(spacing: 8) {
                    Text("thresholds.unavailable").font(.subheadline).foregroundStyle(Palette.muted)
                    Button("trainingLoad.retry") { Task { await reload() } }.buttonStyle(.fjordSecondary)
                }
            case .loaded(let snapshot):
                ThresholdsActiveCard(snapshot: snapshot)
                editorCard
                if !snapshot.overrides.isEmpty { historyCard(snapshot.overrides) }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await reload() }
        .task { await reload() }
        .onChange(of: validFromDate) { _, newValue in
            draft.validFrom = TrainingLoadShaping.apiDay(newValue, calendar: .current)
        }
    }

    private var editorCard: some View {
        FjordCard(spacing: 12) {
            CardTitle(text: "thresholds.edit.title")
            DatePicker("thresholds.validFrom", selection: $validFromDate, displayedComponents: .date)
                .font(.subheadline)
            field("thresholds.field.hrMax", text: $draft.hrMax, prompt: "190", decimal: true)
            field("thresholds.field.hrRest", text: $draft.hrRest, prompt: "52", decimal: true)
            field("thresholds.field.lthr", text: $draft.lthr, prompt: "169", decimal: true)
            field("thresholds.field.pace", text: $draft.thresholdPace, prompt: "04:30", decimal: false)
            field("thresholds.field.css", text: $draft.cssPace, prompt: "01:45", decimal: false)
            Divider()
            Text("thresholds.zones.title").font(.subheadline.weight(.semibold))
            Text("thresholds.zones.hint").font(.footnote).foregroundStyle(Palette.muted)
            HStack(spacing: 8) {
                zoneField("Z1/Z2", index: 0, prompt: "125")
                zoneField("Z2/Z3", index: 1, prompt: "145")
                zoneField("Z3/Z4", index: 2, prompt: "162")
                zoneField("Z4/Z5", index: 3, prompt: "178")
            }
            feedbackView
            Button("thresholds.save") { Task { await save() } }
                .buttonStyle(.fjordPrimary)
                .disabled(busy)
        }
        .font(.subheadline)
    }

    @ViewBuilder private var feedbackView: some View {
        switch feedback {
        case .saved:
            Text("thresholds.saved").font(.footnote).foregroundStyle(Palette.primary)
        case .deleted:
            Text("thresholds.deleted").font(.footnote).foregroundStyle(Palette.primary)
        case .invalid:
            Text("thresholds.invalid").font(.footnote).foregroundStyle(Palette.danger)
        case .failed:
            Text("thresholds.saveError").font(.footnote).foregroundStyle(Palette.danger)
        case nil:
            EmptyView()
        }
    }

    private func field(_ label: LocalizedStringKey, text: Binding<String>, prompt: String, decimal: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
            TextField(label, text: text, prompt: Text(verbatim: prompt))
                .textFieldStyle(.roundedBorder)
                .keyboardType(decimal ? .decimalPad : .numbersAndPunctuation)
                .autocorrectionDisabled()
        }
    }

    private func zoneField(_ title: String, index: Int, prompt: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: title).font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
            TextField(text: $draft.zones[index], prompt: Text(verbatim: prompt)) {
                Text(verbatim: title)
            }
            .textFieldStyle(.roundedBorder)
            .keyboardType(.decimalPad)
        }
    }

    private func historyCard(_ overrides: [ThresholdOverrideItem]) -> some View {
        FjordCard(spacing: 10) {
            CardTitle(text: "thresholds.history.title")
            ForEach(overrides.reversed()) { item in
                Divider()
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(verbatim: item.validFrom).font(.subheadline.weight(.semibold)).monospacedDigit()
                        Spacer()
                        Button("thresholds.history.load") { applyToDraft(item) }
                            .font(.caption.weight(.semibold))
                        Button("thresholds.history.delete", role: .destructive) {
                            Task { await remove(item.validFrom) }
                        }
                        .font(.caption.weight(.semibold))
                        .disabled(busy)
                    }
                    Text(verbatim: Self.summary(item)).font(.caption).foregroundStyle(Palette.muted).monospacedDigit()
                }
            }
        }
    }

    private func applyToDraft(_ item: ThresholdOverrideItem) {
        draft = ThresholdOverrideDraft(item: item)
        if let parsedDate = TrainingLoadShaping.day(item.validFrom, calendar: .current) {
            validFromDate = parsedDate
        }
    }

    private func reload() async {
        let session = auth.sessionId
        let outcome = await APIThresholdsSource(client: auth.sessionClient(forSession: session)).load()
        guard auth.isSessionActive(session) else { return }
        switch outcome {
        case .ok(let snapshot):
            state = .loaded(snapshot)
            if let todayOverride = snapshot.overrides.first(where: { $0.validFrom == snapshot.date }) {
                applyToDraft(todayOverride)
            } else if let date = TrainingLoadShaping.day(snapshot.date, calendar: .current) {
                validFromDate = date
                draft.validFrom = snapshot.date
            }
        case .consentRequired:
            state = .consentRequired
        case .signedOut, .unavailable, .deleted, .invalid:
            state = .unavailable
        }
    }

    private func save() async {
        guard let parsed = ThresholdsFormat.parseDraft(draft) else {
            feedback = .invalid
            return
        }
        busy = true
        let session = auth.sessionId
        let outcome = await APIThresholdsSource(client: auth.sessionClient(forSession: session))
            .save(validFrom: parsed.validFrom, update: parsed.update)
        busy = false
        guard auth.isSessionActive(session) else { return }
        switch outcome {
        case .ok:
            feedback = .saved
            await reload()
        case .invalid:
            feedback = .invalid
        case .consentRequired:
            state = .consentRequired
        default:
            feedback = .failed
        }
    }

    private func remove(_ validFrom: String) async {
        busy = true
        let session = auth.sessionId
        let outcome = await APIThresholdsSource(client: auth.sessionClient(forSession: session))
            .delete(validFrom: validFrom)
        busy = false
        guard auth.isSessionActive(session) else { return }
        if outcome == .deleted {
            feedback = .deleted
            await reload()
        } else {
            feedback = .failed
        }
    }

    static func summary(_ item: ThresholdOverrideItem) -> String {
        var parts: [String] = []
        if let val = item.hrMax {
            parts.append("\(String(localized: "thresholds.short.hrMax")) \(Int(val.rounded())) bpm")
        }
        if let val = item.hrRest {
            parts.append("\(String(localized: "thresholds.short.hrRest")) \(Int(val.rounded())) bpm")
        }
        if let val = item.lthr {
            parts.append("\(String(localized: "thresholds.short.lthr")) \(Int(val.rounded())) bpm")
        }
        if let val = item.thresholdSpeedMps {
            let formatted = ThresholdsFormat.formatValue(key: "thresholdSpeedMps", value: val)
            parts.append("\(String(localized: "thresholds.short.pace")) \(formatted)")
        }
        if let val = item.cssMps {
            let formatted = ThresholdsFormat.formatValue(key: "cssMps", value: val)
            parts.append("\(String(localized: "thresholds.short.css")) \(formatted)")
        }
        if let zones = item.hrZoneBoundaries {
            let joined = zones.map { "\(Int($0.rounded()))" }.joined(separator: "/")
            parts.append("Z \(joined) bpm")
        }
        return parts.joined(separator: " · ")
    }
}

/// Active thresholds on today's date, marking each as user-set, estimated or derived.
private struct ThresholdsActiveCard: View {
    let snapshot: ThresholdsSnapshot

    var body: some View {
        FjordCard(spacing: 10) {
            CardTitle(text: "thresholds.active \(snapshot.date)")
            row("thresholds.field.hrMax", key: "hrMax", value: snapshot.hrMax)
            row("thresholds.field.hrRest", key: "hrRest", value: snapshot.hrRest)
            row("thresholds.field.lthr", key: "lthr", value: snapshot.lthr)
            row("thresholds.field.pace", key: "thresholdSpeedMps", value: snapshot.thresholdSpeedMps)
            row("thresholds.field.css", key: "cssMps", value: snapshot.cssMps)
            zonesRow
        }
        .font(.subheadline)
    }

    private func row(_ label: LocalizedStringKey, key: String, value: Double?) -> some View {
        HStack {
            Text(label).foregroundStyle(Palette.muted)
            Spacer()
            if let value {
                Text(verbatim: ThresholdsFormat.formatValue(key: key, value: value))
                    .fontWeight(.semibold).monospacedDigit()
                let isEstimated = snapshot.estimated.contains(key)
                StatusBadge(
                    text: isEstimated ? "trainingLoad.source.estimated" : "trainingLoad.source.user",
                    color: isEstimated ? Palette.muted : Palette.primary)
            } else {
                Text("profile.unset").foregroundStyle(Palette.muted)
            }
        }
    }

    private var zonesRow: some View {
        let custom = snapshot.hrZoneBoundaries?.map { Int($0.rounded()) }
        let effective = custom ?? snapshot.derivedZoneBoundaries
        return HStack {
            Text("thresholds.zones.label").foregroundStyle(Palette.muted)
            Spacer()
            if let effective {
                Text(verbatim: "\(effective.map(String.init).joined(separator: "/")) bpm")
                    .fontWeight(.semibold).monospacedDigit()
                StatusBadge(
                    text: custom == nil
                        ? "thresholds.source.derived"
                        : (snapshot.hasManualZones ? "thresholds.source.manual" : "thresholds.source.apple"),
                    color: custom != nil ? Palette.primary : Palette.muted)
            } else {
                Text("profile.unset").foregroundStyle(Palette.muted)
            }
        }
    }
}
