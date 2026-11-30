import EnduvaKit
import SwiftUI

/// The Watch home after the Stitch "Enduva Nordic — Apple Watch" screen, until the device session (2.8a): the
/// status line, the form and week tile and the next-session card. There is no data on the Watch yet, so the tiles
/// show a dash and the card says what is coming instead of a sample workout. In the dark Fjord palette (the Watch is
/// dark only, so `Palette` always resolves its dark values here; `AccentColor` is the dark `primary`).
struct WatchRootView: View {
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 4) {
                        Circle().fill(Palette.primary).frame(width: 8, height: 8).accessibilityHidden(true)
                        Text(verbatim: "Enduva").font(.caption.weight(.semibold)).foregroundStyle(Palette.primary)
                    }
                    .accessibilityAddTraits(.isHeader)
                    HStack {
                        Metric(title: "watch.form", alignment: .leading)
                        Spacer()
                        Metric(title: "watch.week", alignment: .trailing)
                    }
                    .padding(8)
                    .background(Palette.background, in: .rect(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.border))
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text("watch.next").font(.caption.weight(.semibold)).foregroundStyle(Palette.primary)
                            Spacer()
                            Image(systemName: "figure.run").foregroundStyle(Palette.primary).accessibilityHidden(true)
                        }
                        Text("watch.next.empty").font(.manrope(16, relativeTo: .headline)).foregroundStyle(Palette.text)
                        Text("shell.status").font(.footnote).foregroundStyle(Palette.muted)
                    }
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Palette.surface, in: .rect(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Palette.border))
                    .accessibilityElement(children: .combine)
                    NavigationLink("licenses.title") {
                        LicensesList().navigationTitle(Text("licenses.title"))
                    }
                }
            }
        }
        .preferredColorScheme(.dark)
    }
}

/// A small label with a dash for the value: there is nothing to show until the Watch has data.
private struct Metric: View {
    let title: LocalizedStringKey
    let alignment: HorizontalAlignment

    var body: some View {
        VStack(alignment: alignment, spacing: 0) {
            Text(title).font(.caption2.weight(.semibold)).foregroundStyle(Palette.muted)
            Text(verbatim: "–").font(.manrope(18, relativeTo: .headline)).foregroundStyle(Palette.primary)
                .accessibilityLabel(Text("watch.noData"))
        }
        .accessibilityElement(children: .combine)
    }
}

#Preview {
    WatchRootView()
}
