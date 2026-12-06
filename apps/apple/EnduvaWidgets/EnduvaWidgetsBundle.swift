import SwiftUI
import WidgetKit

/// The iPhone app's widget extension: for now only the running workout's Live Activity (task 2.7).
@main
struct EnduvaWidgetsBundle: WidgetBundle {
    var body: some Widget {
        WorkoutLiveActivityWidget()
    }
}
