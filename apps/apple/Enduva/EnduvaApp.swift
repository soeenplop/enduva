import EnduvaKit
import SwiftUI

@main
struct EnduvaApp: App {
    @State private var auth: AuthModel
    @State private var consents: ConsentsModel
    @State private var healthSync: HealthSyncController
    private let watchLink: PhoneWatchLink

    init() {
        // The values come from the build configuration (Config/Debug.xcconfig, Config/Release.xcconfig); a build
        // without them is broken, not something a user can fix.
        guard let config = AppConfig(info: Bundle.main.infoDictionary ?? [:]) else {
            fatalError("The Enduva* keys are missing from Info.plist")
        }
        let auth = AuthModel(auth: AuthAPI(config: config), store: KeychainTokenStore())
        let consents = ConsentsModel(auth: auth)
        let healthStore = LiveHealthKitStore()
        let healthSync = HealthSyncController(healthStore: healthStore, backgroundDelivery: healthStore)
        _auth = State(initialValue: auth)
        _consents = State(initialValue: consents)
        _healthSync = State(initialValue: healthSync)
        watchLink = PhoneWatchLink(auth: auth)
        // Before launch ends: a Watch that starts mirroring a workout launches this app and needs the handler.
        healthSync.workoutMirror = PhoneWorkoutMirror(watchLink: watchLink)
        // HealthKit launches the app in the background for new workouts; its observer must exist before launch ends.
        healthSync.startBackgroundSync(auth: auth, consents: consents)
        FjordStyle.apply()
    }

    var body: some Scene {
        WindowGroup {
            #if DEBUG
                // The UI tests' fixture launches: the activity list on synthetic data, the consent screen, strength,
                // the nutrition diary and the plan calendar, without sign-in or a server.
                if ProcessInfo.processInfo.arguments.contains(ActivityFixtures.launchArgument) {
                    NavigationStack { ActivityFixtures.ListView() }.fjordDefaults()
                } else if ProcessInfo.processInfo.arguments.contains(ConsentSetupFixture.launchArgument) {
                    ConsentSetupFixture.SetupView().fjordDefaults()
                } else if ProcessInfo.processInfo.arguments.contains(WorkoutFixtures.launchArgument) {
                    WorkoutFixtures.StrengthFixtureView().fjordDefaults()
                } else if ProcessInfo.processInfo.arguments.contains(NutritionFixtures.launchArgument) {
                    NutritionFixtures.DiaryFixtureView().fjordDefaults()
                } else if ProcessInfo.processInfo.arguments.contains(PlanFixtures.launchArgument) {
                    NavigationStack { PlanFixtures.CalendarView() }.fjordDefaults()
                } else {
                    root
                }
            #else
                root
            #endif
        }
    }

    private var root: some View {
        RootView(auth: auth, consents: consents, healthSync: healthSync).fjordDefaults()
            .environment(\.watchLink, watchLink)
            // A new sign-in opens the Watch linking window and hands the paired Watch its code (ADR-0005).
            .onChange(of: auth.state) { old, new in
                if old == .signedOut, new != .signedOut { watchLink.signedIn() }
            }
    }
}
