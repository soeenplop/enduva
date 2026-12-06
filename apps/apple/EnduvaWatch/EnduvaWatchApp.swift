import EnduvaKit
import SwiftUI

@main
struct EnduvaWatchApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @State private var device: WatchDeviceSession
    @State private var workouts: WatchWorkoutModel
    @State private var recorder: HealthWorkoutRecorder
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
        // The Watch's own strength store, synced with its own session; a session that ends wipes it (ADR-0005).
        // Work of an ended session never resumes into the next: the model checks the store's session ticket after
        // every await, and a HealthKit start carries the ticket it was requested in.
        let store = WatchStrengthStore(auth: auth, consents: ConsentsModel(auth: auth))
        let recorder = HealthWorkoutRecorder()
        let workouts = WatchWorkoutModel(store: store, recorder: recorder)
        auth.onSessionEnded = {
            recorder.discard()
            store.wipe()
            workouts.reset()
        }
        _recorder = State(initialValue: recorder)
        _workouts = State(initialValue: workouts)
        link = WatchLinkReceiver(device: device)
    }

    var body: some Scene {
        WindowGroup {
            WatchRootView(device: device, workouts: workouts, recorder: recorder) { link.requestLink() }
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            if device.isSignedIn {
                Task {
                    await device.verify()
                    // Sends what was logged offline (e.g. with the phone off) and pulls new routines.
                    await workouts.refresh()
                }
            } else {
                link.requestLink()
            }
        }
    }
}
