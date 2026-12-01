import EnduvaKit
import SwiftUI

/// Sign-in while signed out; the tabs otherwise.
struct RootView: View {
    let auth: AuthModel

    var body: some View {
        switch auth.state {
        case .signedOut:
            SignInView(auth: auth)
        case .signedIn(let email):
            MainView(auth: auth, email: email)
        }
    }
}
