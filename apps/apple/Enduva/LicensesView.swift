import SwiftUI

/// The notices and licence texts of third-party material the app ships (`Licenses/`), as the web apps serve them
/// under `/licenses/`.
struct LicensesView: View {
    private static let files = ["NOTICE", "Apache-2.0", "Manrope-OFL-1.1"]

    var body: some View {
        List(Self.files, id: \.self) { name in
            Section {
                Text(verbatim: Self.text(name)).font(.footnote.monospaced()).textSelection(.enabled)
            }
            .fjordCard()
        }
        .fjordList()
        .navigationTitle(Text("licenses.title"))
    }

    private static func text(_ name: String) -> String {
        guard let url = Bundle.main.url(forResource: name, withExtension: "txt") else { return "" }
        return (try? String(contentsOf: url, encoding: .utf8)) ?? ""
    }
}

#Preview {
    NavigationStack { LicensesView() }
}
