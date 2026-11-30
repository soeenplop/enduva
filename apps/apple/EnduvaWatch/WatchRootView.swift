import EnduvaKit
import SwiftUI

/// The Watch shell until the device session (2.8a): the mark, the name and the open-source licences, in the dark
/// Fjord palette (the Watch is dark only, so `Palette` always resolves its dark values here; `AccentColor` is the
/// dark `primary`).
struct WatchRootView: View {
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 8) {
                    BrandMark()
                        .frame(width: 56)
                    Text(verbatim: "Enduva")
                        .font(.manrope(20, relativeTo: .headline))
                        .foregroundStyle(Palette.text)
                    Text("shell.status")
                        .font(.footnote)
                        .foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center)
                    NavigationLink("licenses.title") {
                        LicensesList().navigationTitle(Text("licenses.title"))
                    }
                }
            }
        }
        .preferredColorScheme(.dark)
    }
}

#Preview {
    WatchRootView()
}
