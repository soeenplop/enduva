import EnduvaKit
import SwiftUI
import WidgetKit

/// The iPhone app's widget extension: the running workout's Live Activity (task 2.7) and today's nutrition on the
/// Home and Lock Screen (task 3.10).
@main
struct EnduvaWidgetsBundle: WidgetBundle {
    init() {
        Typography.registerFonts()
    }

    var body: some Widget {
        WorkoutLiveActivityWidget()
        NutritionWidget()
    }
}
