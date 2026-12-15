import EnduvaKit
import SwiftUI
import WidgetKit

/// One view per family: the kcal ring (small), ring with macros and water (medium), and the Lock Screen's gauge and
/// lines. Without a snapshot of today everything shows zero and "nothing logged yet".
struct NutritionWidgetView: View {
    let snapshot: NutritionWidgetSnapshot?

    @Environment(\.widgetFamily) private var family

    var body: some View {
        switch family {
        case .systemMedium:
            HStack(spacing: 16) {
                KcalRing(snapshot: snapshot)
                VStack(alignment: .leading, spacing: 6) {
                    Bar(
                        title: "widget.nutrition.protein", value: snapshot?.proteinG,
                        target: snapshot?.targets?.proteinG)
                    Bar(title: "widget.nutrition.carbs", value: snapshot?.carbsG, target: snapshot?.targets?.carbsG)
                    Bar(title: "widget.nutrition.fat", value: snapshot?.fatG, target: snapshot?.targets?.fatG)
                    Bar(
                        title: "widget.nutrition.water", value: snapshot?.waterMl,
                        target: Int(snapshot?.waterTargetMl ?? NutritionWidgetSnapshot.defaultWaterTargetMl),
                        unit: "ml", color: Palette.primary)
                }
            }
        case .accessoryCircular:
            Gauge(value: progress(snapshot)) {
                Image(systemName: "fork.knife")
            } currentValueLabel: {
                Text(verbatim: kcalHeadline(snapshot)).minimumScaleFactor(0.5)
            }
            .gaugeStyle(.accessoryCircularCapacity)
            .widgetAccentable()
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 2) {
                Label {
                    HStack(spacing: 4) {
                        Text(verbatim: kcalHeadline(snapshot))
                        Text(kcalCaption(snapshot))
                    }
                } icon: {
                    Image(systemName: "fork.knife")
                }
                .font(.headline).widgetAccentable()
                Label {
                    Text(verbatim: waterLine(snapshot))
                } icon: {
                    Image(systemName: "drop.fill")
                }
                ProgressView(value: progress(snapshot))
            }
            .lineLimit(1)
        default:
            KcalRing(snapshot: snapshot).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func waterLine(_ snapshot: NutritionWidgetSnapshot?) -> String {
        let target = Int(snapshot?.waterTargetMl ?? NutritionWidgetSnapshot.defaultWaterTargetMl)
        return "\(rounded(snapshot?.waterMl)) / \(target.formatted()) ml"
    }
}

/// The kcal left of the target (or eaten, without one) inside a ring filling with what was eaten.
private struct KcalRing: View {
    let snapshot: NutritionWidgetSnapshot?

    var body: some View {
        ZStack {
            Circle().stroke(Palette.surfaceStrong, lineWidth: 10)
            Circle().trim(from: 0, to: progress(snapshot))
                .stroke(over ? Palette.warning : Palette.primary, style: StrokeStyle(lineWidth: 10, lineCap: .round))
                .rotationEffect(.degrees(-90))
            VStack(spacing: 0) {
                Text(verbatim: kcalHeadline(snapshot)).font(.manrope(24, relativeTo: .title2))
                    .foregroundStyle(Palette.text).minimumScaleFactor(0.6)
                Text(kcalCaption(snapshot)).font(.caption2).foregroundStyle(Palette.muted).multilineTextAlignment(
                    .center)
            }
            .padding(14)
        }
        .padding(4)
    }

    private var over: Bool { (snapshot?.remainingKcal ?? 0) < 0 }
}

/// A macro or water amount against its target, as a labelled bar.
private struct Bar: View {
    let title: LocalizedStringKey
    let value: Double?
    let target: Int?
    var unit = "g"
    var color = Palette.secondary

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text(title).foregroundStyle(Palette.muted)
                Spacer()
                Text(verbatim: amount).foregroundStyle(Palette.text).monospacedDigit()
            }
            .font(.caption2).lineLimit(1)
            ProgressView(value: min(value ?? 0, Double(target ?? 0)), total: Double(max(target ?? 1, 1)))
                .tint(color)
        }
    }

    private var amount: String {
        guard let target else { return "\(rounded(value)) \(unit)" }
        return "\(rounded(value)) / \(target.formatted()) \(unit)"
    }
}

/// The share of the kcal target eaten, 0...1; 0 without a target.
private func progress(_ snapshot: NutritionWidgetSnapshot?) -> Double {
    guard let snapshot, let target = snapshot.targets?.kcal, target > 0 else { return 0 }
    return min(max(snapshot.kcal / Double(target), 0), 1)
}

/// The big number: kcal left (or over) of the target, else kcal eaten.
private func kcalHeadline(_ snapshot: NutritionWidgetSnapshot?) -> String {
    guard let snapshot else { return 0.formatted() }
    guard let remaining = snapshot.remainingKcal else { return rounded(snapshot.kcal) }
    return abs(remaining).formatted()
}

private func kcalCaption(_ snapshot: NutritionWidgetSnapshot?) -> LocalizedStringKey {
    guard let snapshot else { return "widget.nutrition.empty" }
    guard let remaining = snapshot.remainingKcal else { return "widget.nutrition.kcalEaten" }
    return remaining < 0 ? "widget.nutrition.kcalOver" : "widget.nutrition.kcalLeft"
}

private func rounded(_ value: Double?) -> String { Int((value ?? 0).rounded()).formatted() }
