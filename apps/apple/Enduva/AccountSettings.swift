import EnduvaAPIClient
import EnduvaKit
import SwiftUI

typealias SettingsAPI = Components.Schemas

struct AccountSettings: View {
    let auth: AuthModel
    let profile: Profile
    let etag: String
    let consents: ConsentsModel
    let reload: () async -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    private var weekdayNames: [String] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = locale
        return calendar.weekdaySymbols
    }
    @State private var name = ""
    @State private var birthday = ""
    @State private var height = ""
    @State private var zone = ""
    @State private var language = ""
    @State private var sex = ""
    @State private var goals = Set<ProfileGoal>()
    @State private var preferences = SettingsAPI.Preferences(weekStart: 1, units: .metric, waterMl: 0)
    @State private var busy = false
    @State private var failed = false
    @State private var loaded = false

    var body: some View {
        Form {
            Section {
                TextField("profile.displayName", text: $name)
                TextField("settings.birthday", text: $birthday).keyboardType(.numbersAndPunctuation)
                Picker("profile.sex", selection: $sex) {
                    Text("profile.unset").tag("")
                    Text("profile.sex.female").tag("female")
                    Text("profile.sex.male").tag("male")
                }
                if consents.isGranted(.health_data) {
                    TextField("settings.cm", text: $height).keyboardType(.decimalPad)
                }
                Picker("profile.language", selection: $language) {
                    if !profile.localeChosen { Text("profile.unset").tag("") }
                    Text(verbatim: "Deutsch").tag("de")
                    Text(verbatim: "English").tag("en")
                }
            }
            Section("profile.goals") {
                ForEach(ProfileGoal.allCases, id: \.self) { goal in
                    Toggle(
                        isOn: Binding(
                            get: { goals.contains(goal) },
                            set: { if $0 { goals.insert(goal) } else { goals.remove(goal) } })
                    ) { goal.label }
                }
            }
            DisclosureGroup("settings.advanced") {
                Picker("profile.timeZone", selection: $zone) {
                    ForEach(Set(TimeZone.knownTimeZoneIdentifiers + [zone]).sorted(), id: \.self) {
                        Text(verbatim: $0).tag($0)
                    }
                }
                Picker("settings.week", selection: $preferences.weekStart) {
                    ForEach(1...7, id: \.self) { day in
                        Text(verbatim: weekdayNames[day % 7]).tag(day)
                    }
                }
                Picker("settings.units", selection: $preferences.units) {
                    Text("settings.metric").tag(SettingsAPI.Preferences.unitsPayload.metric)
                    Text("settings.imperial").tag(SettingsAPI.Preferences.unitsPayload.imperial)
                }
                LabeledContent("settings.water") {
                    TextField("settings.water", value: $preferences.waterMl, format: .number.grouping(.never))
                        .keyboardType(.numberPad).multilineTextAlignment(.trailing)
                }
            }
            Button("foodPref.save") { Task { await save() } }
            if failed { Text("settings.failed").foregroundStyle(.red) }
        }.disabled(busy).navigationTitle("settings.profile.title").toolbar(.visible, for: .navigationBar)
            .onAppear {
                guard !loaded else { return }
                loaded = true
                name = profile.displayName ?? ""
                birthday = profile.birthDate ?? ""
                sex = profile.sex?.rawValue ?? ""
                if consents.isGranted(.health_data) { height = profile.heightCm.map { String($0) } ?? "" }
                language = profile.localeChosen ? profile.locale.rawValue : ""
                zone = profile.timeZone
                goals = Set(profile.goals)
                if let value = profile.preferences {
                    preferences = .init(
                        weekStart: value.weekStart,
                        units: value.units == .imperial ? .imperial : .metric, waterMl: value.waterMl)
                }
            }
    }

    private func save() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        let session = auth.sessionId
        var patch = identityPatch()
        guard applyHeight(to: &patch) else { failed = true; return }
        let outcome = await auth.updateProfile(patch, etag: etag, consents: consents)
        guard auth.isSessionActive(session) else { return }
        failed = outcome != .saved
        if outcome == .saved || outcome == .conflict { await reload() }
        if outcome == .saved { dismiss() }
    }

    private func identityPatch() -> ProfileUpdate {
        var patch = ProfileUpdate(
            goals: ProfileGoal.allCases.filter(goals.contains), preferences: preferences,
            locale: profile.localeChosen && language == profile.locale.rawValue ? nil : .init(rawValue: language),
            timeZone: zone)
        var clear = ProfileUpdate.clearFieldsPayload()
        if name.isEmpty {
            if profile.displayName != nil { clear.append(.displayName) }
        } else {
            patch.displayName = name
        }
        if birthday.isEmpty {
            if profile.birthDate != nil { clear.append(.birthDate) }
        } else if birthday != profile.birthDate {
            patch.birthDate = birthday
        }
        if sex.isEmpty {
            if profile.sex != nil { clear.append(.sex) }
        } else if sex != profile.sex?.rawValue {
            patch.sex = .init(rawValue: sex)
        }
        if !clear.isEmpty { patch.clearFields = clear }
        return patch
    }

    private func applyHeight(to patch: inout ProfileUpdate) -> Bool {
        guard consents.isGranted(.health_data) else { return true }
        if height.isEmpty {
            if profile.heightCm != nil { patch.clearFields = (patch.clearFields ?? []) + [.heightCm] }
            return true
        }
        guard let value = Double(height.replacingOccurrences(of: ",", with: ".")), value.isFinite else { return false }
        if value != profile.heightCm { patch.heightCm = value }
        return true
    }
}
