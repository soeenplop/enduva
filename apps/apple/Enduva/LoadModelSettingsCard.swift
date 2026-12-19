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
