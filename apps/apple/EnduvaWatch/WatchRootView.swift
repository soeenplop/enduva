import EnduvaKit
import SwiftUI

/// The Watch home after the Stitch "Enduva Nordic — Apple Watch" screen: the status line, the form and week tile,
/// the next-session card and the start of a Watch-only strength workout (task 2.8b), which then fills the screen. There is no data on the Watch yet, so the tiles show a dash and the card says what is coming
/// instead of a sample workout. Without its own device session (ADR-0005) it asks the user to sign in on the iPhone.
/// In the dark Fjord palette (the Watch is dark only, so `Palette` always resolves its dark values here;
/// `AccentColor` is the dark `primary`).
struct WatchRootView: View {
    let device: WatchDeviceSession
    let workouts: WatchWorkoutModel
    let recorder: HealthWorkoutRecorder
    /// Asks the iPhone for a link code again.
    let requestLink: () -> Void

    var body: some View {
        if !device.isSignedIn {
            LinkView(status: device.status, requestLink: requestLink)
        } else if workouts.active != nil {
            WatchWorkoutView(model: workouts, heartRate: recorder.heartRate)
        } else {
            home
                .sheet(item: Bindable(workouts).finished) { WorkoutSummarySheet(workout: $0) }
                .task { await workouts.load() }
        }
    }

    private var home: some View {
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
                    NavigationLink("watch.workout.start") { RoutinePickerView(model: workouts) }
                        .tint(Palette.primary)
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

/// Signed out: the Watch gets its session from the signed-in iPhone app.
private struct LinkView: View {
    let status: WatchDeviceSession.Status
    let requestLink: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text("watch.link.title").font(.manrope(16, relativeTo: .headline)).foregroundStyle(Palette.text)
                    .accessibilityAddTraits(.isHeader)
                if status == .linking {
                    ProgressView().frame(maxWidth: .infinity)
                    Text("watch.link.linking").font(.footnote).foregroundStyle(Palette.muted)
                } else {
                    Text(status == .failed ? "watch.link.failed" : "watch.link.text")
                        .font(.footnote).foregroundStyle(Palette.muted)
                    Button("watch.link.retry", action: requestLink)
                }
            }
        }
        .preferredColorScheme(.dark)
    }
}
