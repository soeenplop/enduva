import EnduvaKit
import UIKit

/// HealthKit background delivery (task 1.3b): new workouts are imported when HealthKit reports them, also after a
/// background launch, and HealthKit may wake the app only while health-data consent and access allow it.
extension HealthSyncController {
    /// Registers the HealthKit workout observer. Called once early during app launch, so a background launch for a new
    /// workout finds it. Each change runs the incremental import, after a background launch loading the signed-in
    /// account first.
    func startBackgroundSync(auth: AuthModel, consents: ConsentsModel) {
        backgroundSync?.start { [weak self] in
            await self?.runBackgroundImport(auth: auth, consents: consents)
        }
    }

    /// Lets HealthKit wake the app for new workouts once HealthKit access was requested and health-data consent is
    /// active. Called after authorization (the connect flow) and after each successful catch-up.
    func enableBackgroundSyncIfAllowed(auth: AuthModel, consents: ConsentsModel) async {
        guard let backgroundSync, case .signedIn = auth.state else { return }
        await backgroundSync.enableIfAllowed(
            authorization: authorizationState, hasConsent: consents.allowsUse(.health_data))
    }

    /// Stops HealthKit from waking the app: on sign-out and when health-data consent was withdrawn.
    func disableBackgroundSync() async {
        await backgroundSync?.disable()
    }

    /// One observer callback: the regular catch-up (anchored import, sync, stream upload) under a background task so
    /// the upload can finish, then the Apple Watch workout schedule. Skipped quietly while signed out; the catch-up
    /// itself checks consent and access.
    private func runBackgroundImport(auth: AuthModel, consents: ConsentsModel) async -> HealthKitCatchUpStatus? {
        guard case .signedIn = auth.state else { return nil }
        let assertion = BackgroundTaskAssertion(name: "healthkit-import")
        defer { assertion.end() }
        if accountId == nil {
            _ = await loadAccount(
                auth: auth, consents: consents, loadProfile: { await auth.loadProfile(forSession: $0) },
                loadConsents: { await consents.load() })
        }
        guard authorizationState == .requested else { return nil }
        let status = await catchUp(auth: auth, consents: consents)?.status
        await syncWorkoutScheduleInBackground(auth: auth)
        return status
    }
}

/// Asks iOS for time to finish work after the app left the foreground; ended when done or when the time runs out.
@MainActor
private final class BackgroundTaskAssertion {
    private var task = UIBackgroundTaskIdentifier.invalid

    init(name: String) {
        task = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
            MainActor.assumeIsolated { self?.end() }
        }
    }

    func end() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}
