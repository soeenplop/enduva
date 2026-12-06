import EnduvaKit
import SwiftUI

@main
struct EnduvaWatchApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @State private var device: WatchDeviceSession
    private let link: WatchLinkReceiver

    init() {
        Typography.registerFonts()
        // The values come from the build configuration (Config/EnduvaWatch-Info.plist); a build without them is broken.
        guard let config = AppConfig(info: Bundle.main.infoDictionary ?? [:]) else {
            fatalError("The Enduva* keys are missing from Info.plist")
        }
        // The Watch's own session in its own Keychain (ADR-0005), refreshed at Auth without the iPhone.
        let auth = AuthModel(auth: AuthAPI(config: config), store: KeychainTokenStore())
        let device = WatchDeviceSession(auth: auth)
        _device = State(initialValue: device)
        link = WatchLinkReceiver(device: device)
    }

    var body: some Scene {
        WindowGroup {
            WatchRootView(device: device) { link.requestLink() }
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            if device.isSignedIn {
                Task { await device.verify() }
            } else {
                link.requestLink()
            }
        }
    }
}
