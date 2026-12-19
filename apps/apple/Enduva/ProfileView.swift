import EnduvaKit
import SwiftUI

/// Profile and settings after the web settings screen ("Web · Konto · Einstellungen, Export & Löschung"), as cards:
/// the profile, food search preferences, devices, consents, data export,
/// help (on the website) and about (legal pages, data sources and licences), sign-out and account deletion. `MainView` loads the profile and handles onboarding.
struct ProfileView: View {
    @Environment(\.watchLink) private var watchLink
    @State private var watchLinked: Bool?
    let auth: AuthModel
    let email: String
    let result: ProfileResult?
    let consents: ConsentsModel
    let healthSync: HealthSyncController
    let reload: () async -> Void
    let openTraining: () -> Void

    var body: some View {
        NavigationStack {
            CardPage {
                PageTitle(text: "profile.title")
                header
                FjordCard(spacing: 12) {
                    CardTitle(text: "settings.profile.title")
                    switch result {
                    case .loaded(let profile, _): fields(profile)
                    case .unavailable:
                        Text("profile.unavailable").font(.subheadline).foregroundStyle(Palette.danger)
                        Button("profile.retry") { Task { await reload() } }.buttonStyle(.fjordSecondary)
                    case .signedOut, nil: ProgressView().frame(maxWidth: .infinity)
                    }
                }
                .font(.subheadline)
                if case .loaded(let profile, let etag) = result {
                    FjordCard(spacing: 12) {
                        NavigationLink("settings.edit") {
                            AccountSettings(
                                auth: auth, profile: profile, etag: etag, consents: consents, reload: reload
                            ).id(etag)
                        }
                        if consents.isGranted(.health_data) {
                            NavigationLink("settings.nutrition") {
                                NutritionSettings(request: .init(auth: auth, health: consents)) {
                                    await healthSync.nutrition?.loadTargets()
                                }
                            }
                        } else {
                            Text("settings.consent").font(.footnote)
                        }
                        NavigationLink("settings.zones") { ZoneSettings(request: .init(auth: auth)) }
                        NavigationLink("settings.export.title") { ExportSettings(request: .init(auth: auth)) }
                    }.id(auth.sessionId)
                    DisclosureGroup("settings.advanced") {
                        NavigationLink("settings.hevy") {
                            HevySettings(request: .init(auth: auth, health: consents), consents: consents)
                        }
                        if consents.isGranted(.health_data) {
                            NavigationLink("settings.periods") {
                                PeriodSettings(request: .init(auth: auth, health: consents)) {
                                    await healthSync.nutrition?.loadTargets()
                                }
                            }
                        }
                        LoadModelSettingsCard(auth: auth, profile: profile, etag: etag, reload: reload)
                            .id("\(etag)-\(profile.loadModel)")
                        ThresholdsLinkCard(auth: auth, consents: consents)
                        WorkoutScheduleCard(model: healthSync.workoutSchedule) {
                            healthSync.plannedSessions(auth: auth)
                        }
                        FoodSearchSettings(auth: auth, profile: profile, etag: etag, reload: reload)
                            .id(etag)
                    }
                }
                devices
                ConsentSettingsCard(model: consents)
                FjordCard(spacing: 12) {
                    CardTitle(text: "settings.about.title")
                    Link(destination: AboutLinks.site(.help, language: Bundle.main.preferredLocalizations.first)) {
                        SettingsRow(title: "settings.help.open", systemImage: "arrow.up.right.square")
                    }
                    NavigationLink {
                        AboutView()
                    } label: {
                        SettingsRow(title: "settings.about.open", systemImage: "chevron.right")
                    }
                }
                if let watchLink, watchLink.isSupported {
                    FjordCard(spacing: 8) {
                        CardTitle(text: "watch.connect.title")
                        Text("watch.connect.text").font(.footnote).foregroundStyle(Palette.muted)
                        Button("watch.connect") { watchLink.connect() }.buttonStyle(.fjordSecondary)
                    }
                }
                Button("signOut") { Task { await auth.signOut(revoking: .otherDevices) } }.buttonStyle(.fjordSecondary)
                FjordCard(spacing: 8) {
                    Text("delete.title").font(.manrope(18, relativeTo: .headline)).foregroundStyle(Palette.danger)
                        .accessibilityAddTraits(.isHeader)
                    Text("delete.text").font(.footnote).foregroundStyle(Palette.muted)
                    DeleteAccountButton(auth: auth).buttonStyle(.fjordDanger)
                }
                .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.danger))
            }
            .refreshable {
                await reload()
                await consents.load()
                await healthSync.nutrition?.loadWeight()
            }
            .task(id: auth.sessionId) { await loadWatch() }
            .task { await healthSync.nutrition?.loadWeight() }
            .toolbar(.hidden, for: .navigationBar)
        }
    }

    private var header: some View {
        HStack(spacing: 16) {
            let name = profileName
            InitialsAvatar(name: name, email: email, size: 56)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: name ?? email).font(.manrope(18, relativeTo: .headline))
                if name != nil { Text(verbatim: email).font(.footnote).foregroundStyle(Palette.muted) }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var profileName: String? {
        guard case .loaded(let profile, _) = result, let name = profile.displayName, !name.isEmpty else { return nil }
        return name
    }

    private func loadWatch() async {
        let session = auth.sessionId
        watchLinked = nil
        guard let devices = try? await auth.sessionClient(forSession: session).listDevices().ok.body.json,
            auth.isSessionActive(session)
        else { return }
        watchLinked = devices.items.contains { $0.kind == .watch }
    }

    private var devices: some View {
        let healthConnected = consents.isGranted(.health_data) && healthSync.authorizationState == .requested
        return FjordCard(spacing: 12) {
            CardTitle(text: "settings.devices.title")
            LabeledContent {
                StatusBadge(
                    text: healthConnected ? "healthImport.status.requested" : "settings.notConnected",
                    color: healthConnected ? Palette.primary : Palette.muted)
            } label: {
                Text(verbatim: "Apple Health")
            }
            if !healthConnected && healthSync.authorizationState != .unavailable {
                ConnectHealthButton(auth: auth, consents: consents, healthSync: healthSync)
            }
            Button("settings.devices.manage", action: openTraining).buttonStyle(.fjordSecondary)
            LabeledContent {
                if let watchLinked {
                    StatusBadge(
                        text: watchLinked ? "settings.connected" : "settings.notConnected",
                        color: watchLinked ? Palette.primary : Palette.muted)
                } else {
                    Text("profile.unset")
                }
            } label: {
                Text(verbatim: "Apple Watch")
            }
            Text("settings.devices.text").font(.footnote).foregroundStyle(Palette.muted)
        }
        .font(.subheadline)
    }

    @ViewBuilder
    private func fields(_ profile: Profile) -> some View {
        LabeledContent("profile.displayName") { optional(profile.displayName) }
        LabeledContent("profile.birthDate") { optional(profile.birthDate.flatMap(Self.formatDate)) }
        LabeledContent("profile.sex") {
            switch profile.sex {
            case .female: Text("profile.sex.female")
            case .male: Text("profile.sex.male")
            default: Text("profile.unset")
            }
        }
        LabeledContent("profile.height") {
            let height = HealthDataGate.height(profile.heightCm, granted: consents.isGranted(.health_data))
            optional(height.map { BodyFormat.height(cm: $0) })
        }
        LabeledContent("profile.weight") { weight }
        LabeledContent("profile.goals") {
            if profile.goals.isEmpty {
                Text("profile.unset")
            } else {
                VStack(alignment: .trailing) {
                    ForEach(profile.goals, id: \.self) { $0.label }
                }
            }
        }
        LabeledContent("profile.language") {
            Text(verbatim: Locale.current.localizedString(forLanguageCode: profile.locale.rawValue) ?? "")
        }
        LabeledContent("profile.timeZone") { Text(verbatim: profile.timeZone) }
        LabeledContent("profile.loadModel") {
            Text(
                TrainingLoadScale(apiValue: profile.loadModel) == .tss
                    ? "profile.loadModel.tss" : "profile.loadModel.trimp")
        }
    }

    /// The latest weight with the day and where it came from (logged here or on the web, or Apple Health).
    @ViewBuilder
    private var weight: some View {
        if let metric = healthSync.nutrition?.latestWeight {
            VStack(alignment: .trailing, spacing: 2) {
                if case .loaded(let profile, _) = result, profile.preferences?.units == .imperial {
                    Text(verbatim: BodyFormat.weight(kg: metric.value, imperial: true))
                } else {
                    Text(verbatim: BodyFormat.weight(kg: metric.value))
                }
                Text(
                    "profile.weight.measured \(BodyFormat.measuredOn(metric)) \(String(localized: BodyFormat.source(metric.source)))"
                )
                .font(.footnote).foregroundStyle(Palette.muted)
            }
        } else {
            Text("profile.unset")
        }
    }

    private func optional(_ value: String?) -> Text {
        value.map { Text(verbatim: $0) } ?? Text("profile.unset")
    }

    /// `YYYY-MM-DD` as a calendar date in the user's format; no time zone applies to a birth date.
    static func formatDate(_ value: String) -> String? {
        let parts = value.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3,
            let date = Calendar(identifier: .gregorian).date(
                from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
        else { return nil }
        return date.formatted(date: .long, time: .omitted)
    }
}

/// A tappable settings row: title and a trailing symbol (chevron for in-app, arrow for the web).
private struct SettingsRow: View {
    let title: LocalizedStringKey
    let systemImage: String

    var body: some View {
        HStack {
            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text)
            Spacer()
            Image(systemName: systemImage).font(.footnote.weight(.semibold)).foregroundStyle(Palette.muted)
                .accessibilityHidden(true)
        }
        .contentShape(.rect)
    }
}

private struct FoodSearchSettings: View {
    let auth: AuthModel
    let profileID: String
    let etag: String
    let reload: () async -> Void
    @State private var country: String
    @State private var stores: String
    @State private var saving = false
    @State private var failed = false
    @State private var retryETag: String?

    init(auth: AuthModel, profile: Profile, etag: String, reload: @escaping () async -> Void) {
        self.auth = auth
        profileID = profile.id
        self.etag = etag
        self.reload = reload
        _country = State(initialValue: profile.foodSearch?.country ?? "DACH")
        _stores = State(initialValue: profile.foodSearch?.retailers.joined(separator: ", ") ?? "")
    }

    var body: some View {
        FjordCard(spacing: 12) {
            CardTitle(text: "foodPref.title")
            Picker("foodPref.country", selection: $country) {
                Text("foodPref.all").tag("DACH")
                Text("foodPref.de").tag("DE")
                Text("foodPref.at").tag("AT")
                Text("foodPref.ch").tag("CH")
            }
            .pickerStyle(.menu)
            Text("foodPref.stores").font(.subheadline.weight(.semibold))
            TextField("foodPref.stores", text: $stores, prompt: Text(verbatim: "ALDI, REWE"))
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
            Text("foodPref.hint").font(.footnote).foregroundStyle(Palette.muted)
            if failed {
                (retryETag == nil ? Text("foodPref.error") : Text("foodPref.conflict"))
                    .foregroundStyle(Palette.danger)
            }
            Button("foodPref.save") {
                saving = true
                Task {
                    let retailers = stores.split(separator: ",")
                        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                        .filter { !$0.isEmpty }
                    let patch = ProfileUpdate(foodSearch: .init(country: country, retailers: retailers))
                    let outcome = await auth.updateProfile(patch, etag: retryETag ?? etag)
                    failed = outcome != .saved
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
        }
        .disabled(saving)
    }
}
