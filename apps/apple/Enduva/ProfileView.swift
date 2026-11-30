import EnduvaKit
import SwiftUI

/// The profile the web app shows (read-only here, edited in onboarding and on the web), consents, sign-out and account
/// deletion. `MainView` loads the profile and handles onboarding.
struct ProfileView: View {
    let auth: AuthModel
    let email: String
    let result: ProfileResult?
    let consents: ConsentsModel
    let reload: () async -> Void

    var body: some View {
        NavigationStack {
            List {
                Section {
                    LabeledContent("profile.email") { Text(verbatim: email) }
                    switch result {
                    case .loaded(let profile, _): fields(profile)
                    case .unavailable:
                        Text("profile.unavailable").foregroundStyle(Palette.danger)
                        Button("profile.retry") { Task { await reload() } }
                    case .signedOut, nil: ProgressView()
                    }
                }
                .fjordCard()
                Section {
                    NavigationLink("consent.title") { ConsentsView(model: consents) }
                    NavigationLink("licenses.title") { LicensesView() }
                }
                .fjordCard()
                Section {
                    Button("signOut", role: .destructive) { Task { await auth.signOut() } }
                }
                .fjordCard()
                Section {
                    DeleteAccountButton(auth: auth)
                } footer: {
                    Text("delete.text")
                }
                .fjordCard()
            }
            .fjordList()
            .navigationTitle(Text("profile.title"))
            .refreshable { await reload() }
        }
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
            optional(profile.heightCm.map { Measurement(value: $0, unit: UnitLength.centimeters).formatted() })
        }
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
