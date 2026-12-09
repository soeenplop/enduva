import AuthenticationServices
import EnduvaKit
import SwiftUI

/// In-app account deletion (App Review 5.1.1(v)). For an Apple account whose authorization the server can't revoke
/// yet, the user first confirms with Apple, which hands the server a token (task 0.14). If that fails, deletion still
/// works and the screen says how to remove Enduva under Apple ID → Sign in with Apple. The button and its error, for a
/// list section or a card.
struct DeleteAccountButton: View {
    let auth: AuthModel

    @State private var confirming = false
    @State private var appleStep = false
    @State private var appleFailed = false
    @State private var pending = false
    @State private var failed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button("delete.start", role: .destructive) { confirming = true }
                .tint(Palette.danger)
                .disabled(pending)
                .accessibilityIdentifier("delete.start")
            if failed { Text("delete.error").font(.footnote).foregroundStyle(Palette.danger) }
        }
        .confirmationDialog("delete.confirmTitle", isPresented: $confirming, titleVisibility: .visible) {
            Button("delete.confirm", role: .destructive) { Task { await prepare() } }
        } message: {
            Text("delete.confirmText")
        }
        .sheet(isPresented: $appleStep) {
            AppleConfirmSheet(failed: appleFailed, onCredential: storeCode) {
                appleStep = false
                Task { await delete() }
            }
            .presentationDetents([.medium, .large])
        }
    }

    private func prepare() async {
        pending = true
        failed = false
        switch await auth.prepareDeletion() {
        case .ready: await delete()
        case .appleReauth:
            appleFailed = false
            appleStep = true
            pending = false
        case .signedOut: pending = false
        case .unavailable:
            failed = true
            pending = false
        }
    }

    /// The re-auth's code goes to the API; on success the deletion goes on at once.
    private func storeCode(_ result: Result<ASAuthorization, any Error>) {
        guard case .success(let authorization) = result,
            let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
            let code = credential.authorizationCode.flatMap({ String(data: $0, encoding: .utf8) })
        else {
            if case .failure(ASAuthorizationError.canceled) = result { return }
            appleFailed = true
            return
        }
        Task {
            if await auth.storeAppleCode(code) {
                appleStep = false
                await delete()
            } else {
                appleFailed = true
            }
        }
    }

    private func delete() async {
        pending = true
        defer { pending = false }
        let account = auth.accountId
        // `deleted` and `signedOut` end the session: the app shows sign-in again, and the session's end closes and
        // deletes the open food cache. Its file goes here as well, in case no cache was open.
        switch await auth.deleteAccount() {
        case .unavailable: failed = true
        case .deleted:
            if let account {
                FoodCache.delete(account: account)
                HealthNutritionSync.deleteLedger(account: account)
                RecognitionQueue.delete(account: account)
            }
        case .signedOut: break
        }
    }
}

/// Confirm with Apple, or, if that didn't work, delete anyway with the instructions for removing Enduva by hand.
private struct AppleConfirmSheet: View {
    let failed: Bool
    let onCredential: (Result<ASAuthorization, any Error>) -> Void
    let deleteAnyway: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            Text("delete.apple.text").multilineTextAlignment(.center)
            SignInWithAppleButton(.continue) { request in
                request.requestedScopes = []
            } onCompletion: { result in
                onCredential(result)
            }
            .frame(height: 50)
            if failed {
                Text("delete.apple.manual").font(.callout).foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center)
                Button("delete.apple.anyway", role: .destructive, action: deleteAnyway)
            }
        }
        .padding(24)
    }
}
