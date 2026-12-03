import EnduvaKit
import SwiftUI

@main
struct EnduvaApp: App {
    @State private var auth: AuthModel

    init() {
        // The values come from the build configuration (Config/Debug.xcconfig, Config/Release.xcconfig); a build
        // without them is broken, not something a user can fix.
        guard let config = AppConfig(info: Bundle.main.infoDictionary ?? [:]) else {
            fatalError("The Enduva* keys are missing from Info.plist")
        }
        _auth = State(initialValue: AuthModel(auth: AuthAPI(config: config), store: KeychainTokenStore()))
        FjordStyle.apply()
    }

    var body: some Scene {
        WindowGroup {
            #if DEBUG
                // The UI tests' fixture launch: the activity list on synthetic data, without sign-in or a server.
                if ProcessInfo.processInfo.arguments.contains(ActivityFixtures.launchArgument) {
                    NavigationStack {
                        ActivityListView(
                            activities: ActivityFixtures.items, refresh: {},
                            loadPreview: ActivityFixtures.preview(for:),
                            healthImport: { EmptyView() })
                    }
                    .fjordDefaults()
                } else {
                    RootView(auth: auth).fjordDefaults()
                }
            #else
                RootView(auth: auth).fjordDefaults()
            #endif
        }
    }
}
