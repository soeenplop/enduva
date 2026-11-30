import EnduvaKit
import SwiftUI

/// The Watch shell until the device session (2.8a): the mark, the name and the open-source licences.
struct WatchRootView: View {
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 8) {
                    BrandMark()
                        .frame(width: 72)
                    Text(verbatim: "Enduva")
                        .font(.headline)
                    Text("shell.status")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    NavigationLink("licenses.title") {
                        LicensesList().navigationTitle(Text("licenses.title"))
                    }
                }
            }
        }
    }
}

#Preview {
    WatchRootView()
}
