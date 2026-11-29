import EnduvaKit
import SwiftUI
import WebKit

/// Cloudflare Turnstile in a web view: Auth requires its token for a password sign-in (`supabase/config.toml`,
/// `[auth.captcha]`), as on the web. The page gets the web app's origin, which the site key allows. `token` is set
/// when the check passes and cleared when it expires; a token is single use, so the caller recreates the view
/// (`.id(_:)`) after each attempt.
struct TurnstileView: UIViewRepresentable {
    let config: AppConfig
    @Binding var token: String?

    func makeCoordinator() -> Coordinator { Coordinator(token: $token) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(context.coordinator, name: "turnstile")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.loadHTMLString(page, baseURL: config.webOrigin)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        view.configuration.userContentController.removeScriptMessageHandler(forName: "turnstile")
    }

    private var page: String {
        // JSON-encoded, so the values can't break out of the script.
        let options = [
            "sitekey": config.turnstileSiteKey,
            "language": Locale.current.language.languageCode?.identifier == "de" ? "de" : "en",
        ]
        let json = (try? JSONEncoder().encode(options)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        return """
            <!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
            <style>html,body{margin:0;background:transparent}body{display:flex;justify-content:center}</style>
            <script>
            const post = (token) => window.webkit.messageHandlers.turnstile.postMessage(token);
            function ready() {
              turnstile.render('#widget', Object.assign(\(json), {
                theme: 'auto', callback: post, 'expired-callback': () => post(''), 'error-callback': () => post('')
              }));
            }
            </script>
            <script src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=ready&render=explicit" async>
            </script></head><body><div id="widget"></div></body></html>
            """
    }

    final class Coordinator: NSObject, WKScriptMessageHandler {
        private let token: Binding<String?>

        init(token: Binding<String?>) {
            self.token = token
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            let value = message.body as? String ?? ""
            token.wrappedValue = value.isEmpty ? nil : value
        }
    }
}
