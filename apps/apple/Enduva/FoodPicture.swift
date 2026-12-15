import EnduvaKit
import SwiftUI

struct FoodPicture: View {
    let name: String
    let imageUrl: String?
    var size: CGFloat = 48

    private var symbol: String {
        let lower = name.lowercased()
        let symbols = [
            ("apfel", "🍎"), ("apple", "🍎"), ("banan", "🍌"), ("erdbeer", "🍓"), ("strawberr", "🍓"),
            ("heidelbeer", "🫐"), ("blueberr", "🫐"), ("brot", "🍞"), ("bread", "🍞"), ("milch", "🥛"), ("milk", "🥛"),
            ("käse", "🧀"), ("cheese", "🧀"), ("hafer", "🥣"), ("oat", "🥣"), ("tomat", "🍅"), ("karotte", "🥕"),
            ("carrot", "🥕"), ("nudel", "🍝"), ("pasta", "🍝"), ("hühnerei", "🥚"), ("kartoffel", "🥔"), ("potato", "🥔"),
            ("chicken", "🍗"), ("hähnchen", "🍗"), ("fisch", "🐟"), ("fish", "🐟"), ("coffee", "☕"), ("kaffee", "☕"),
        ]
        return symbols.first { lower.contains($0.0) }?.1 ?? "🍽️"
    }

    var body: some View {
        AsyncImage(url: imageUrl.flatMap(URL.init(string:))) { phase in
            if let image = phase.image {
                image.resizable().scaledToFit()
            } else {
                Text(verbatim: symbol).font(.system(size: size * 0.55))
            }
        }
        .frame(width: size, height: size)
        .background(Palette.muted.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
        .accessibilityHidden(true)
    }
}

struct FoodIdentity: View {
    let food: LoggableFood

    var body: some View {
        HStack(spacing: 12) {
            FoodPicture(name: food.name, imageUrl: food.imageUrl, size: 80)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: food.name).font(.headline)
                if let designation = food.designation { Text(verbatim: designation).font(.subheadline) }
                let details = [food.brand ?? (food.source == .bls ? "BLS" : nil), food.quantity].compactMap { $0 }
                if !details.isEmpty { Text(verbatim: details.joined(separator: " · ")).font(.subheadline) }
                if food.imageUrl != nil { Text(verbatim: "© Open Food Facts · CC BY-SA 3.0").font(.caption2) }
            }
        }
    }
}
