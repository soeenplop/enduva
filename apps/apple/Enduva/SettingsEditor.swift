import EnduvaAPIClient
import EnduvaKit
import SwiftUI

enum SettingsError: Error { case invalid }

@MainActor @Observable
final class SettingsRequest {
    let client: Client
    private let auth: AuthModel
    private let session: UUID
    var active: Bool { auth.isSessionActive(session) }
    private(set) var busy = false
    private(set) var failed = false
    private(set) var saved = false
    init(auth: AuthModel, health: ConsentsModel? = nil) {
        self.auth = auth
        session = auth.sessionId
        client = auth.sessionClient(
            forSession: session,
            admit: { [session] operation in
                try await MainActor.run {
                    guard auth.isSessionActive(session),
                        health == nil || health?.allowsUse(.health_data) == true || operation == "disconnectHevy"
                            || operation == "getHevyStatus"
                    else { throw SettingsError.invalid }
                }
            })
    }

    func run(saving: Bool = true, _ action: @escaping @MainActor (Client) async throws -> Void) {
        guard !busy, auth.isSessionActive(session) else { return }
        busy = true
        failed = false
        saved = false
        Task {
            defer { busy = false }
            do { try await action(client); saved = saving && auth.isSessionActive(session) } catch { failed = true }
        }
    }
}

struct SettingsForm<Content: View>: View {
    let request: SettingsRequest
    let title: LocalizedStringKey
    let load: @MainActor (Client) async throws -> Void
    @ViewBuilder let content: () -> Content
    var body: some View {
        Form {
            if request.busy { ProgressView() }
            if request.failed {
                Text("settings.failed").foregroundStyle(.red)
                Button("profile.retry") { request.run(saving: false, load) }
            }
            if request.saved { Text("settings.saved") }
            content()
        }.disabled(request.busy).navigationTitle(title).toolbar(.visible, for: .navigationBar)
            .task { request.run(saving: false, load) }
    }
}

struct NutritionSettings: View {
    @State var request: SettingsRequest
    let refresh: () async -> Void
    @State private var goal = SettingsAPI.NutritionGoalData(
        goal: .maintain, paceKgPerWeek: 0, activitySource: .estimate, activityLevel: .moderate, activeEnergyShare: 0.7,
        activeEnergyWindowDays: 7)
    @State private var protein = ""
    @State private var fat = ""
    @State private var ready = false
    @State private var original: SettingsAPI.NutritionGoal?

    var body: some View {
        SettingsForm(request: request, title: "settings.nutrition", load: load) {
            if ready {
                Picker("settings.nutrition", selection: $goal.goal) {
                    Text("settings.lose").tag(SettingsAPI.NutritionGoalType.lose)
                    Text("settings.maintain").tag(SettingsAPI.NutritionGoalType.maintain)
                    Text("settings.gain").tag(SettingsAPI.NutritionGoalType.gain)
                }
                if goal.goal != .maintain {
                    LabeledContent("settings.pace") {
                        TextField("settings.pace", value: $goal.paceKgPerWeek, format: .number).keyboardType(
                            .decimalPad
                        ).multilineTextAlignment(.trailing)
                    }
                    LabeledContent("settings.delta", value: Self.delta(goal).formatted())
                }
                DisclosureGroup("settings.advanced") {
                    activity
                    Section("settings.macros") {
                        TextField("settings.protein", text: $protein).keyboardType(.decimalPad)
                        TextField("settings.fat", text: $fat).keyboardType(.decimalPad)
                    }
                }
                Button("foodPref.save") {
                    request.run { client in
                        var data = goal
                        data.proteinGPerKg = try Self.optionalValue(protein)
                        data.fatShare = try Self.optionalValue(fat).map { $0 / 100 }
                        try await checkVersion(client)
                        original = try await client.putNutritionGoal(body: .json(data)).ok.body.json
                        await refresh()
                    }
                }
                if original != nil {
                    Button("settings.remove", role: .destructive) {
                        request.run { client in
                            try await checkVersion(client)
                            _ = try await client.deleteNutritionGoal().noContent
                            try await load(client)
                            await refresh()
                        }
                    }
                }
            }
        }
    }

    static func delta(_ goal: SettingsAPI.NutritionGoalData) -> Int {
        guard goal.goal != .maintain, (0...1).contains(goal.paceKgPerWeek) else { return 0 }
        return Int((goal.paceKgPerWeek * 1100).rounded()) * (goal.goal == .lose ? -1 : 1)
    }

    static func optionalValue(_ text: String) throws -> Double? {
        if text.isEmpty { return nil }
        guard let value = Double(text.replacingOccurrences(of: ",", with: ".")), value.isFinite else {
            throw SettingsError.invalid
        }
        return value
    }

    @ViewBuilder private var activity: some View {
        Picker("settings.source", selection: $goal.activitySource) {
            Text("settings.estimate").tag(SettingsAPI.NutritionActivitySource.estimate)
            Text("settings.measure").tag(SettingsAPI.NutritionActivitySource.measure)
        }
        if goal.activitySource == .estimate {
            Picker("settings.level", selection: $goal.activityLevel) {
                Text("settings.sedentary").tag(SettingsAPI.NutritionActivityLevel.sedentary)
                Text("settings.light").tag(SettingsAPI.NutritionActivityLevel.light)
                Text("settings.moderate").tag(SettingsAPI.NutritionActivityLevel.moderate)
                Text("settings.active").tag(SettingsAPI.NutritionActivityLevel.active)
                Text("settings.veryActive").tag(SettingsAPI.NutritionActivityLevel.very_active)
            }
        } else {
            Picker("settings.share", selection: $goal.activeEnergyShare) {
                ForEach(0...10, id: \.self) { value in Text(verbatim: "\(value*10)%").tag(Optional(Double(value) / 10))
                }
            }
            Picker("settings.window", selection: $goal.activeEnergyWindowDays) {
                ForEach(1...7, id: \.self) { value in Text(verbatim: String(value)).tag(Optional(value)) }
            }
        }
    }

    private func checkVersion(_ client: Client) async throws {
        switch try await client.getNutritionGoal() {
        case .ok(let response): guard try response.body.json == original else { throw SettingsError.invalid }
        case .notFound where original == nil: break
        default: throw SettingsError.invalid
        }
    }

    private func load(_ client: Client) async throws {
        switch try await client.getNutritionGoal() {
        case .ok(let response):
            let data = try response.body.json
            goal = .init(
                goal: data.goal, paceKgPerWeek: data.paceKgPerWeek, activitySource: data.activitySource,
                activityLevel: data.activityLevel, activeEnergyShare: data.activeEnergyShare,
                activeEnergyWindowDays: data.activeEnergyWindowDays)
            protein = data.proteinGPerKg.map { String($0) } ?? ""
            fat = data.fatShare.map { String($0 * 100) } ?? ""
            original = data
        case .notFound:
            original = nil
            goal = .init(
                goal: .maintain, paceKgPerWeek: 0, activitySource: .estimate, activityLevel: .moderate,
                activeEnergyShare: 0.7, activeEnergyWindowDays: 7)
            protein = ""
            fat = ""
        default: throw SettingsError.invalid
        }
        ready = true
    }
}
