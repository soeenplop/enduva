import AuthenticationServices
import EnduvaKit
import SwiftUI

/// Sign-in with email and password, as on the web, and with Google when Auth has it enabled. There is no sign-up:
/// it is locked on production until G1 (G1.0), so the screen says accounts are invite-only for now.
struct SignInView: View {
    let auth: AuthModel

    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @State private var email = ""
    @State private var password = ""
    @State private var captchaToken: String?
    /// A new value recreates the Turnstile widget: each token works once.
    @State private var attempt = 0
    @State private var pending = false
    @State private var error: LocalizedStringKey?
    @State private var googleEnabled = false

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                BrandMark().frame(width: 64)
                Text(verbatim: "Enduva").font(.manropeExtraBold(34, relativeTo: .largeTitle))
                Text("shell.tagline").font(.title3).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                VStack(spacing: 12) {
                    TextField("signIn.email", text: $email)
                        .textContentType(.username)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityIdentifier("signIn.email")
                    SecureField("signIn.password", text: $password)
                        .textContentType(.password)
                        .submitLabel(.go)
                        .onSubmit { if canSubmit { signIn() } }
                        .accessibilityIdentifier("signIn.password")
                }
                .textFieldStyle(.fjord)
                TurnstileView(config: auth.config, token: $captchaToken)
                    .id(attempt)
                    .frame(height: 80)
                if let error {
                    Text(error).foregroundStyle(Palette.danger).font(.callout).multilineTextAlignment(.center)
                }
                Button(action: signIn) {
                    Text("signIn.submit").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(!canSubmit)
                .accessibilityIdentifier("signIn.submit")
                if googleEnabled {
                    Button(action: signInWithGoogle) {
                        Text("signIn.google").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                    .disabled(pending)
                }
                Text("signIn.inviteOnly").font(.footnote).foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center)
            }
            .padding(24)
        }
        .scrollDismissesKeyboard(.interactively)
        .foregroundStyle(Palette.text)
        .background(Palette.background)
        .task { googleEnabled = await auth.googleEnabled() }
    }

    private var canSubmit: Bool { !pending && !email.isEmpty && !password.isEmpty && captchaToken != nil }

    private func signIn() {
        guard let captchaToken else { return }
        run {
            defer {
                self.captchaToken = nil
                attempt += 1
            }
            try await auth.signIn(email: email, password: password, captchaToken: captchaToken)
        }
    }

    private func signInWithGoogle() {
        run {
            let pkce = PKCE()
            let scheme = auth.config.oauthCallbackURL.scheme ?? ""
            let callback: URL
            do {
                callback = try await webAuthenticationSession.authenticate(
                    using: auth.authorizeURL(provider: "google", pkce: pkce), callback: .customScheme(scheme),
                    preferredBrowserSession: .ephemeral, additionalHeaderFields: [:])
            } catch ASWebAuthenticationSessionError.canceledLogin {
                return
            } catch {
                throw GoogleSignInFailed()
            }
            let code = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems?
                .first { $0.name == "code" }?.value
            guard let code else { throw GoogleSignInFailed() }
            try await auth.signIn(code: code, verifier: pkce.verifier)
        }
    }

    private func run(_ action: @escaping () async throws -> Void) {
        pending = true
        error = nil
        Task {
            defer { pending = false }
            do {
                try await action()
            } catch let failure as AuthError {
                error = Self.message(for: failure)
            } catch {
                self.error = "signIn.error.google"
            }
        }
    }

    static func message(for error: AuthError) -> LocalizedStringKey {
        switch error {
        // Like the web app: an unconfirmed address gets the same answer, so it doesn't reveal an account.
        case .invalidCredentials, .emailNotConfirmed, .sessionExpired: "signIn.error.invalidCredentials"
        case .captchaFailed: "signIn.error.captcha"
        case .rateLimited: "signIn.error.rateLimited"
        case .unavailable: "signIn.error.unavailable"
        }
    }
}

private struct GoogleSignInFailed: Error {}
