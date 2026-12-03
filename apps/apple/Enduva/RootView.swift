import EnduvaKit
import SwiftUI

/// Sign-in while signed out; the tabs otherwise. Health sync and consents live at app level, so a background launch
/// for a new workout can import it without any view.
struct RootView: View {
    let auth: AuthModel
    let consents: ConsentsModel
    let healthSync: HealthSyncController

    var body: some View {
        Group {
            switch auth.state {
            case .signedOut:
                SignInView(auth: auth)
            case .signedIn(let email):
                MainView(auth: auth, email: email, consents: consents, healthSync: healthSync)
            }
        }
        .onChange(of: auth.state) { _, state in
            guard state == .signedOut else { return }
            Task { await healthSync.disableBackgroundSync() }
        }
        .onChange(of: healthDataWithdrawn) { _, withdrawn in
            guard withdrawn else { return }
            Task { await healthSync.disableBackgroundSync() }
        }
    }

    /// Health-data consent is known to be withdrawn (loaded and not given), not merely unknown.
    private var healthDataWithdrawn: Bool {
        consents.loaded && consents.failure == nil && !consents.isGranted(.health_data)
    }
}
