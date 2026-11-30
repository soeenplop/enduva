import EnduvaKit
import SwiftUI

@main
struct EnduvaWatchApp: App {
    init() {
        Typography.registerFonts()
    }

    var body: some Scene {
        WindowGroup {
            WatchRootView()
        }
    }
}
