import EnduvaKit
import HealthKit
import SwiftUI
import WatchKit

/// Takes the workout the iPhone started (`startWatchApp`), which launches or wakes this app, and the workout session
/// to recover after a crash relaunch, which may come without an activation (task 2.9).
final class WatchAppDelegate: NSObject, WKApplicationDelegate {
    /// Set by the app before any workout can arrive.
    @MainActor static var startForPhone: (HKWorkoutConfiguration) -> Void = { _ in }
    @MainActor static var recover: () -> Void = {}

    func handle(_ workoutConfiguration: HKWorkoutConfiguration) {
        MainActor.assumeIsolated { Self.startForPhone(workoutConfiguration) }
    }

    func handleActiveWorkoutRecovery() {
        MainActor.assumeIsolated { Self.recover() }
    }
}

@main
struct EnduvaWatchApp: App {
    @WKApplicationDelegateAdaptor private var delegate: WatchAppDelegate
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
        let recorder = HealthWorkoutRecorder(generation: store.generation)
        let link = WatchLinkReceiver(device: device)
        let workouts = WatchWorkoutModel(store: store, recorder: recorder, phoneReachable: { link.isPhoneReachable })
        // A mirrored workout (task 2.9): the iPhone's changes arrive over the session's data channel, or queued.
        let receive: (MirroredWorkoutMessage) -> Void = { message in Task { await workouts.receive(message) } }
        recorder.onReceive = receive
        link.onMirrored = receive
        WatchAppDelegate.startForPhone = { configuration in
            guard device.isSignedIn else { return }
            Task { await recorder.startForPhone(configuration, ticket: store.generation.ticket) }
        }
        WatchAppDelegate.recover = {
            guard device.isSignedIn else { return }
            Task { await recorder.recover() }
        }
        auth.onSessionEnded = {
            recorder.discard()
            recorder.forgetRecordings()
            store.wipe()
            workouts.reset()
        }
        _recorder = State(initialValue: recorder)
        _workouts = State(initialValue: workouts)
        self.link = link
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
                    // A session that outlived the app (a crash or relaunch while it ran) records on, before the
                    // refresh's settle would report its workout lost.
                    await recorder.recover()
                    // Sends what was logged offline (e.g. with the phone off) and pulls new routines.
                    await workouts.refresh()
                }
            } else {
                link.requestLink()
            }
        }
    }
}
