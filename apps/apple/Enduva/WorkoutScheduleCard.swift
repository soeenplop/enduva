import EnduvaKit
import SwiftUI
import UIKit

/// The profile's "Send planned workouts to Apple Watch" setting (task 4.4), with what the schedule holds and why it
/// can't work: no Apple Watch support on this iPhone, or permission denied.
struct WorkoutScheduleCard: View {
    let model: WorkoutScheduleModel
    let sessions: () -> PlannedSessionsFetch
    @State private var changing = false

    var body: some View {
        FjordCard(spacing: 8) {
            CardTitle(text: "workoutSchedule.title")
            Toggle("workoutSchedule.toggle", isOn: enabled)
                .disabled(!model.isSupported || changing)
                .font(.subheadline)
            status.font(.footnote).foregroundStyle(Palette.muted)
            if model.status == .denied {
                Button("workoutSchedule.openSettings") {
                    guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
                    UIApplication.shared.open(url)
                }
                .buttonStyle(.fjordSecondary)
            }
        }
    }

    private var enabled: Binding<Bool> {
        Binding(
            get: { model.isEnabled },
            set: { on in
                changing = true
                Task {
                    await model.setEnabled(on, sessions: sessions())
                    changing = false
                }
            })
    }

    @ViewBuilder private var status: some View {
        switch model.status {
        case .off, .waiting: Text("workoutSchedule.text")
        case .unsupported: Text("workoutSchedule.unsupported")
        case .denied: Text("workoutSchedule.denied").foregroundStyle(Palette.danger)
        case .failed: Text("workoutSchedule.failed")
        case .synced(let scheduled, let unsupported):
            VStack(alignment: .leading, spacing: 4) {
                Text("workoutSchedule.scheduled \(scheduled)")
                if unsupported > 0 { Text("workoutSchedule.skipped \(unsupported)") }
            }
        }
    }
}
