import EnduvaKit
import SwiftUI

/// Profile → Open-source licences: the shared notices and licence texts (`EnduvaKit.LicensesList`).
struct LicensesView: View {
    var body: some View {
        LicensesList().navigationTitle(Text("licenses.title"))
    }
}

#Preview {
    NavigationStack { LicensesView() }
}
