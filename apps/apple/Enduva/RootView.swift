import EnduvaKit
import SwiftUI

/// Sign-in while signed out; the signed-in screen otherwise.
struct RootView: View {
    let auth: AuthModel

    var body: some View {
        switch auth.state {
        case .signedOut:
            SignInView(auth: auth)
        case .signedIn(let email):
            VStack(spacing: 16) {
                Text(verbatim: email)
                Button("signOut") { Task { await auth.signOut() } }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .foregroundStyle(Palette.text)
            .background(Palette.background)
        }
    }
}
