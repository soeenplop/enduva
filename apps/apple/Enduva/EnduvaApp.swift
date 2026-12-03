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
                // The UI tests' fixture launches: the activity list on synthetic data and the consent screen, without sign-in
                // or a server.
                if ProcessInfo.processInfo.arguments.contains(ActivityFixtures.launchArgument) {
                    NavigationStack { ActivityFixtures.ListView() }.fjordDefaults()
                } else if ProcessInfo.processInfo.arguments.contains(ConsentSetupFixture.launchArgument) {
                    ConsentSetupFixture.SetupView().fjordDefaults()
                } else {
                    RootView(auth: auth).fjordDefaults()
                }
            #else
                RootView(auth: auth).fjordDefaults()
            #endif
        }
    }
}
