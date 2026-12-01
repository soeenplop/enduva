import EnduvaKit
import SwiftUI

/// Today, after the Stitch "Enduva Nordic — iPhone App" screen: the date header with the avatar, then the form,
/// endurance, strength and nutrition cards. None of those features exist yet, so each card says what is coming
/// instead of showing numbers.
struct HomeView: View {
    let name: String?
    let email: String
    let openProfile: () -> Void

    var body: some View {
        CardPage {
            header
            FjordCard {
                HStack(alignment: .firstTextBaseline) {
                    Eyebrow(text: "home.form.title")
                    Spacer()
                    StatusBadge(text: "home.comingSoon")
                }
                Text("home.form.empty").font(.subheadline).foregroundStyle(Palette.muted)
            }
            FjordCard {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        Eyebrow(text: "home.endurance.eyebrow", color: Palette.primary)
                        CardTitle(text: "home.endurance.title")
                    }
                    Spacer()
                    Image(systemName: "figure.run").font(.title2).foregroundStyle(Palette.primary)
                        .accessibilityHidden(true)
                }
                Divider().overlay(Palette.border)
                Text("home.endurance.text").font(.footnote).foregroundStyle(Palette.muted)
            }
            FjordCard {
                HStack(spacing: 16) {
                    IconTile(systemName: "dumbbell", tint: Palette.secondary)
                    VStack(alignment: .leading, spacing: 2) {
                        Eyebrow(text: "home.strength.eyebrow", color: Palette.secondary)
                        CardTitle(text: "home.strength.title")
                        Text("home.strength.text").font(.footnote).foregroundStyle(Palette.muted)
                    }
                }
            }
            FjordCard {
                HStack {
                    Image(systemName: "fork.knife").accessibilityHidden(true)
                    CardTitle(text: "tab.nutrition")
                    Spacer()
                    StatusBadge(text: "home.comingSoon")
                }
                Text("home.nutrition.text").font(.footnote).foregroundStyle(Palette.muted)
            }
        }
    }

    private var header: some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 2) {
                let day = Date.now.formatted(.dateTime.weekday(.wide).day().month(.abbreviated))
                Text("home.dateLine \(day) \(Self.week(of: .now))")
                    .font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
                PageTitle(text: "tab.today")
            }
            Spacer()
            Button(action: openProfile) { InitialsAvatar(name: name, email: email) }
                .accessibilityLabel(Text("home.openProfile"))
        }
    }

    /// The ISO 8601 week number ("KW"), the same in every locale.
    static func week(of date: Date) -> Int {
        Calendar(identifier: .iso8601).component(.weekOfYear, from: date)
    }
}

#Preview {
    HomeView(name: "Alex Example", email: "alex@example.com") {}
}
