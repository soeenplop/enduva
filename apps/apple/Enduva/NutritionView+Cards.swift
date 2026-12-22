import EnduvaKit
import SwiftUI

// The diary's sync notices and water card, apart from `NutritionView` to keep it short.
extension NutritionView {
    /// A change the server didn't take: the diary shows the server's version now.
    func noticeCard(_ notice: SyncNotice) -> some View {
        FjordCard(spacing: 8) {
            Label("nutrition.notice.title", systemImage: "exclamationmark.arrow.triangle.2.circlepath")
                .font(.headline)
            Text(Self.noticeText(notice.kind)).font(.subheadline).foregroundStyle(Palette.muted)
            Button("nutrition.notice.dismiss") { Task { await model.dismiss(notice) } }
                .buttonStyle(.fjordSecondary).accessibilityIdentifier("nutrition.notice.dismiss")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("nutrition.notice")
    }

    static func noticeText(_ kind: SyncNotice.Kind) -> LocalizedStringKey {
        switch kind {
        case .conflict: "nutrition.notice.conflict"
        case .gone: "nutrition.notice.gone"
        case .rejected(let reason) where reason == "consent_required": "nutrition.notice.consent"
        case .rejected: "nutrition.notice.rejected"
        case .expired: "nutrition.notice.expired"
        }
    }

    var waterCard: some View {
        FjordCard(spacing: 8) {
            HStack {
                CardTitle(text: "nutrition.water")
                Spacer()
                Text(
                    verbatim: "\(NutritionFormat.amount(model.day.waterMl)) ml"
                        + (waterTarget > 0 ? " / \(waterTarget) ml" : "")
                ).font(.subheadline)
                    .accessibilityIdentifier("nutrition.water.total")
            }
            HStack {
                ForEach([250.0, 500.0], id: \.self) { ml in
                    Button {
                        Task { await model.addWater(ml: ml) }
                    } label: {
                        Text(verbatim: "+\(Int(ml)) ml")
                    }
                    .buttonStyle(.fjordSecondary).accessibilityIdentifier("nutrition.water.add\(Int(ml))")
                }
                if let last = model.day.water.last {
                    Button {
                        Task { await model.deleteWater(last.id) }
                    } label: {
                        Image(systemName: "arrow.uturn.backward")
                    }
                    .buttonStyle(.fjordSecondary).frame(width: 64)
                    .accessibilityLabel(Text("nutrition.water.undo")).accessibilityIdentifier("nutrition.water.undo")
                }
            }
        }
    }
}
