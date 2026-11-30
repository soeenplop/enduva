import SwiftUI

/// The notices and licence texts of the third-party material both apps ship (`Licenses/` in this package's bundle,
/// so the iPhone and the Watch app each carry them), as the web apps serve them under `/licenses/`. The apps add
/// their own navigation title.
public struct LicensesList: View {
    static let files = ["NOTICE", "Apache-2.0", "Manrope-OFL-1.1"]

    public init() {}

    public var body: some View {
        List(Self.files, id: \.self) { name in
            Section {
                Text(verbatim: Self.text(name)).font(.footnote.monospaced())
            }
        }
    }

    static func text(_ name: String) -> String {
        guard let url = Bundle.module.url(forResource: name, withExtension: "txt", subdirectory: "Licenses") else {
            return ""
        }
        return (try? String(contentsOf: url, encoding: .utf8)) ?? ""
    }
}
