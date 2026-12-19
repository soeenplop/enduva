import EnduvaAPIClient
import EnduvaKit
import SwiftUI

struct HevySettings: View {
    @State var request: SettingsRequest
    let consents: ConsentsModel
    @State private var key = ""
    @State private var status: SettingsAPI.HevyStatus?
    @State private var authorization = ""
    @State private var imported: SettingsAPI.HevyRoutineImport?
    @Environment(\.scenePhase) private var phase

    var body: some View {
        SettingsForm(request: request, title: "settings.hevy", load: load) {
            if let status {
                if status.connected {
                    Text("settings.connected")
                    if let url = status.webhookUrl {
                        Text(verbatim: url).textSelection(.enabled).privacySensitive()
                    }
                    if !authorization.isEmpty {
                        Text("settings.webhook")
                        Text(verbatim: authorization).textSelection(.enabled).privacySensitive()
                    }
                    if status.syncError != nil { Text("settings.syncError") }
                    if consents.isGranted(.health_data) {
                        Button("settings.import") {
                            request.run { client in
                                imported = try await client.importHevyRoutines().ok.body.json
                            }
                        }
                        if let imported {
                            LabeledContent("settings.created", value: String(imported.created))
                            LabeledContent("settings.updated", value: String(imported.updated))
                        }
                    }
                    Button("settings.disconnect", role: .destructive) {
                        request.run { client in
                            _ = try await client.disconnectHevy().noContent
                            authorization = ""
                            imported = nil
                            try await load(client)
                        }
                    }
                }
                if consents.isGranted(.health_data) {
                    SecureField("settings.key", text: $key).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("settings.connect") {
                        request.run { client in
                            let secret = key
                            key = ""
                            authorization = try await client.connectHevy(body: .json(.init(apiKey: secret))).ok.body
                                .json.webhookAuthorization
                            try await load(client)
                        }
                    }.disabled(key.isEmpty)
                } else {
                    Text("settings.consent")
                }
            }
        }.onChange(of: phase) { _, value in if value != .active { authorization = ""; key = "" } }
    }

    private func load(_ client: Client) async throws {
        status = try await client.getHevyStatus().ok.body.json
    }
}

struct ExportSettings: View {
    @State var request: SettingsRequest
    @State private var status: SettingsAPI.DataExport?
    @State private var archive: URL?
    @State private var visible = false
    @Environment(\.scenePhase) private var phase

    var body: some View {
        SettingsForm(request: request, title: "settings.export.title", load: load) {
            if let status {
                switch status.status {
                case .pending:
                    Text("settings.pending")
                    Button("settings.refresh") { request.run(saving: false, load) }
                case .ready:
                    if let archive {
                        ShareLink(item: archive) { Text("settings.shareZip") }
                    } else {
                        Button("settings.download") { request.run(saving: false, download) }
                    }
                default:
                    Button("settings.request") {
                        request.run { client in
                            _ = try await client.requestDataExport().accepted
                            try await load(client)
                        }
                    }
                }
            }
        }.onAppear { visible = true }.onDisappear {
            visible = false; clean()
        }
        .onChange(of: phase) { _, value in if value == .background { clean() } }
    }

    private func load(_ client: Client) async throws {
        status = try await client.getDataExport().ok.body.json
    }

    private func clean() {
        if let archive { try? FileManager.default.removeItem(at: archive) }
        archive = nil
    }

    private func download(_ client: Client) async throws {
        let body = try await client.downloadDataExport().ok.body.application_zip
        let url = FileManager.default.temporaryDirectory.appending(path: "Enduva-\(UUID()).zip")
        try Data().write(to: url, options: .completeFileProtection)
        defer { if archive != url { try? FileManager.default.removeItem(at: url) } }
        let file = try FileHandle(forWritingTo: url)
        defer { try? file.close() }
        for try await bytes in body {
            guard request.active, visible, phase == .active else { throw SettingsError.invalid }
            try file.write(contentsOf: bytes)
        }
        guard request.active, visible, phase == .active else { throw SettingsError.invalid }
        archive = url
    }
}
