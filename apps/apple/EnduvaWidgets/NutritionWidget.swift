import EnduvaKit
import SwiftUI
import WidgetKit

/// Today's nutrition on the Home and Lock Screen (task 3.10): calories left, macros and water against the day's
/// targets. It reads only the snapshot the app writes to the App Group container (`NutritionWidgetStore`); the app
/// reloads the timelines after every diary change, and at local midnight the widget falls back to "nothing logged yet"
/// until the app writes the new day. Tapping it opens the diary on today.
struct NutritionWidget: Widget {
    static let kind = "de.enduva.app.nutrition"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: NutritionTimelineProvider()) { entry in
            NutritionWidgetView(snapshot: entry.snapshot)
                .containerBackground(Palette.surface, for: .widget)
                .widgetURL(NutritionWidgetSnapshot.diaryURL)
        }
        .configurationDisplayName(Text("widget.nutrition.name"))
        .description(Text("widget.nutrition.description"))
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular])
    }
}

struct NutritionEntry: TimelineEntry {
    let date: Date
    let snapshot: NutritionWidgetSnapshot?
}

struct NutritionTimelineProvider: TimelineProvider {
    /// The widget gallery's and placeholder's example day.
    static let example = NutritionWidgetSnapshot(
        account: UUID(), date: DiaryMath.day(.now), kcal: 1_420, proteinG: 96, carbsG: 150, fatG: 48, waterMl: 1_250,
        targets: .init(kcal: 2_300, proteinG: 140, carbsG: 260, fatG: 75))

    func placeholder(in context: Context) -> NutritionEntry {
        NutritionEntry(date: .now, snapshot: Self.example)
    }

    func getSnapshot(in context: Context, completion: @escaping (NutritionEntry) -> Void) {
        if context.isPreview {
            completion(placeholder(in: context))
        } else {
            completion(entries(now: .now)[0])
        }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<NutritionEntry>) -> Void) {
        // After the midnight entry the timeline is read again, so a snapshot the app wrote meanwhile shows up.
        completion(Timeline(entries: entries(now: .now), policy: .atEnd))
    }

    private func entries(now: Date) -> [NutritionEntry] {
        NutritionWidgetTimeline.entries(NutritionWidgetStore.shared.read(), now: now).map {
            NutritionEntry(date: $0.date, snapshot: $0.snapshot)
        }
    }
}

#Preview(as: .systemMedium) {
    NutritionWidget()
} timeline: {
    NutritionEntry(date: .now, snapshot: NutritionTimelineProvider.example)
    NutritionEntry(date: .now, snapshot: nil)
}
