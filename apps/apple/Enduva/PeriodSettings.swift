import EnduvaAPIClient
import SwiftUI

struct PeriodSettings: View {
    @State var request: SettingsRequest
    let refresh: () async -> Void
    @State private var periods = [SettingsAPI.MedicationPeriod]()
    @State private var selected: SettingsAPI.MedicationPeriod?
    @State private var substance = SettingsAPI.MedicationSubstance.semaglutide
    @State private var other = ""
    @State private var start = ""
    @State private var end = ""
    @State private var dose = ""
    @State private var unit = SettingsAPI.MedicationDoseUnit.mg
    @State private var frequency = SettingsAPI.MedicationFrequency.weekly
    @State private var effect = SettingsAPI.MedicationEffect.none
    @State private var amount = ""

    var body: some View {
        SettingsForm(request: request, title: "settings.periods", load: load) {
            Section {
                ForEach(periods, id: \.id) { item in
                    Button {
                        edit(item)
                    } label: {
                        Text(
                            verbatim:
                                "\(item.customSubstance ?? item.substance.rawValue.capitalized) · \(item.startDate) – \(item.endDate ?? "…")"
                        )
                    }
                }
                Button("settings.new") { edit(nil) }
            }
            Section {
                Picker("settings.substance", selection: $substance) {
                    ForEach(SettingsAPI.MedicationSubstance.allCases, id: \.self) { value in
                        if value == .other {
                            Text("settings.other").tag(value)
                        } else {
                            Text(verbatim: value.rawValue.capitalized).tag(value)
                        }
                    }
                }
                if substance == .other { TextField("settings.substance", text: $other) }
                TextField("settings.start", text: $start).keyboardType(.numbersAndPunctuation)
                TextField("settings.end", text: $end).keyboardType(.numbersAndPunctuation)
                TextField("settings.dose", text: $dose).keyboardType(.decimalPad)
                Picker("settings.unit", selection: $unit) {
                    Text(verbatim: "mg").tag(SettingsAPI.MedicationDoseUnit.mg)
                    Text(verbatim: "µg").tag(SettingsAPI.MedicationDoseUnit.mcg)
                }
                Picker("settings.frequency", selection: $frequency) {
                    Text("settings.daily").tag(SettingsAPI.MedicationFrequency.daily)
                    Text("settings.weekly").tag(SettingsAPI.MedicationFrequency.weekly)
                }
            }
            Section {
                Picker("settings.effect", selection: $effect) {
                    Text("settings.none").tag(SettingsAPI.MedicationEffect.none)
                    Text(verbatim: "kcal").tag(SettingsAPI.MedicationEffect.fixed)
                    Text(verbatim: "%").tag(SettingsAPI.MedicationEffect.percent)
                }
                if effect != .none { TextField("settings.amount", text: $amount).keyboardType(.numbersAndPunctuation) }
                Button("foodPref.save") { request.run { try await save($0, delete: false) } }
                if selected != nil {
                    Button("settings.remove", role: .destructive) { request.run { try await save($0, delete: true) } }
                }
            }
        }
    }

    private func edit(_ item: SettingsAPI.MedicationPeriod?) {
        selected = item
        substance = item?.substance ?? .semaglutide
        other = item?.customSubstance ?? ""
        start = item?.startDate ?? ""
        end = item?.endDate ?? ""
        dose = item.map { String($0.doseAmount) } ?? ""
        unit = item?.doseUnit ?? .mg
        frequency = item?.frequency ?? .weekly
        effect = item?.effect ?? .none
        amount = item?.effectValue.map { String($0) } ?? ""
    }

    private func load(_ client: Client) async throws {
        periods = try await client.listMedicationPeriods().ok.body.json.items
        edit(nil)
    }

    private func save(_ client: Client, delete: Bool) async throws {
        if let selected {
            let current = try await client.listMedicationPeriods().ok.body.json.items
            guard current.contains(selected) else { throw SettingsError.invalid }
        }
        if delete, let selected {
            _ = try await client.deleteMedicationPeriod(path: .init(id: selected.id)).noContent
        } else {
            guard let value = try NutritionSettings.optionalValue(dose) else { throw SettingsError.invalid }
            let data = SettingsAPI.MedicationPeriodData(
                substance: substance, customSubstance: substance == .other ? other : nil, startDate: start,
                endDate: end.isEmpty ? nil : end, doseAmount: value, doseUnit: unit, frequency: frequency,
                effect: effect, effectValue: effect == .none ? nil : try NutritionSettings.optionalValue(amount))
            if let selected {
                _ = try await client.putMedicationPeriod(path: .init(id: selected.id), body: .json(data)).ok
            } else {
                _ = try await client.createMedicationPeriod(body: .json(data)).created
            }
        }
        try await load(client)
        await refresh()
    }
}

struct ZoneSettings: View {
    @State var request: SettingsRequest
    @State private var zones = [SettingsAPI.PrivacyZone]()
    @State private var selected: SettingsAPI.PrivacyZone?
    @State private var name = ""
    @State private var latitude = ""
    @State private var longitude = ""
    @State private var radius = ""

    var body: some View {
        SettingsForm(request: request, title: "settings.zones", load: load) {
            Section {
                ForEach(zones, id: \.id) { zone in Button(zone.label) { edit(zone) } }
                Button("settings.new") { edit(nil) }
            }
            Section {
                TextField("settings.zoneName", text: $name)
                TextField("settings.latitude", text: $latitude).keyboardType(.numbersAndPunctuation)
                TextField("settings.longitude", text: $longitude).keyboardType(.numbersAndPunctuation)
                TextField("settings.radius", text: $radius).keyboardType(.numberPad)
                Button("foodPref.save") { request.run { try await save($0, delete: false) } }
                if selected != nil {
                    Button("settings.remove", role: .destructive) { request.run { try await save($0, delete: true) } }
                }
            }
        }
    }

    private func edit(_ item: SettingsAPI.PrivacyZone?) {
        selected = item
        name = item?.label ?? ""
        latitude = item.map { String($0.centerLat) } ?? ""
        longitude = item.map { String($0.centerLng) } ?? ""
        radius = item.map { String($0.radiusM) } ?? ""
    }

    private func load(_ client: Client) async throws {
        zones = try await client.listPrivacyZones().ok.body.json.items
        edit(nil)
    }

    private func save(_ client: Client, delete: Bool) async throws {
        if let selected {
            let current = try await client.listPrivacyZones().ok.body.json.items
            guard current.contains(selected) else { throw SettingsError.invalid }
        }
        if delete, let selected {
            _ = try await client.deletePrivacyZone(path: .init(id: selected.id)).noContent
        } else {
            guard let lat = try NutritionSettings.optionalValue(latitude),
                let lng = try NutritionSettings.optionalValue(longitude), let meters = Int(radius)
            else { throw SettingsError.invalid }
            if let selected {
                _ = try await client.updatePrivacyZone(
                    path: .init(id: selected.id),
                    body: .json(.init(label: name, centerLat: lat, centerLng: lng, radiusM: meters))
                ).ok
            } else {
                _ = try await client.createPrivacyZone(
                    body: .json(.init(label: name, centerLat: lat, centerLng: lng, radiusM: meters))
                ).created
            }
        }
        try await load(client)
    }
}
