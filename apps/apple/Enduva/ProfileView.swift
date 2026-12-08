import EnduvaKit
import SwiftUI

/// Profile and settings after the web settings screen ("Web · Konto · Einstellungen, Export & Löschung"), as cards:
/// the profile (read-only here, edited in onboarding and on the web), devices, consents, data export (on the web),
/// about and licences, sign-out and account deletion. `MainView` loads the profile and handles onboarding.
struct ProfileView: View {
    @Environment(\.watchLink) private var watchLink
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
                devices
                ConsentSettingsCard(model: consents)
                FjordCard(spacing: 8) {
                    CardTitle(text: "settings.export.title")
                    Text("settings.export.text").font(.footnote).foregroundStyle(Palette.muted)
                    Link(destination: auth.config.webOrigin.appending(path: "profile")) {
                        Label("settings.export.open", systemImage: "arrow.up.right.square")
                    }
                    .buttonStyle(.fjordSecondary)
                }
                FjordCard(spacing: 12) {
                    CardTitle(text: "settings.about.title")
                    Link(destination: Self.dataSourcesURL(language: Bundle.main.preferredLocalizations.first)) {
                        SettingsRow(title: "settings.dataSources", systemImage: "arrow.up.right")
                    }
                    Divider().overlay(Palette.border)
                    NavigationLink {
                        LicensesView()
                    } label: {
                        SettingsRow(title: "licenses.title", systemImage: "chevron.right")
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

    /// Apple Health import is live (1.3a); the Apple Watch app is still coming.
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
                StatusBadge(text: "home.comingSoon", color: Palette.muted)
            } label: {
                Text(verbatim: "Apple Watch")
            }
            Text("settings.devices.text").font(.footnote).foregroundStyle(Palette.muted)
        }
        .font(.subheadline)
    }

    /// The landing page's data sources and attributions (G1.2) in the app's language: German or else English.
    static func dataSourcesURL(language: String?) -> URL {
        URL(string: "https://enduva.de/\(language == "de" ? "de" : "en")/data-sources/")!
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
            optional(profile.heightCm.map { BodyFormat.height(cm: $0) })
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
    }

    /// The latest weight with the day and where it came from (logged here or on the web, or Apple Health).
    @ViewBuilder
    private var weight: some View {
        if let metric = healthSync.nutrition?.latestWeight {
            VStack(alignment: .trailing, spacing: 2) {
                Text(verbatim: BodyFormat.weight(kg: metric.value))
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
