import EnduvaKit
import SwiftUI

/// The rest countdown after a set is checked off, above the bottom edge of the logging screen: the time left,
/// ±15 seconds and skip. It closes itself when the rest is over, with a haptic.
struct RestTimerBar: View {
    let ends: Date
    let model: WorkoutModel
    @State private var over = false

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let left = max(0, ends.timeIntervalSince(context.date))
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("rest.title").font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
                    Text(Duration.seconds(left.rounded(.up)), format: .time(pattern: .minuteSecond))
                        .font(.title2.monospacedDigit().weight(.semibold)).foregroundStyle(Palette.text)
                        .accessibilityIdentifier("rest.remaining")
                }
                Spacer()
                Button("rest.minus") { model.extendRest(by: -15) }.buttonStyle(.bordered)
                Button("rest.plus") { model.extendRest(by: 15) }.buttonStyle(.bordered)
                Button("rest.skip") { model.skipRest() }.buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("rest.skip")
            }
            .onChange(of: left == 0) { _, isOver in
                guard isOver else { return }
                over = true
                model.skipRest()
            }
        }
        .padding(16)
        .background(.regularMaterial)
        .sensoryFeedback(.success, trigger: over)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("rest.timer")
    }
}

extension Array {
    /// The element at `index`, or nil past the end.
    subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}
