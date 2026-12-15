import EnduvaKit
import SwiftUI

/// Apple Health import, opened from the activity list: connection, GDPR consent gate, manual & foreground catch-up
/// status, and recently imported workouts (including delayed/missing GPS route states per the Stitch reference).
struct HealthImportView: View {
    let auth: AuthModel
    let consents: ConsentsModel
    let healthSync: HealthSyncController

    @State private var longImport = false

    var body: some View {
        CardPage {
            connectionCard
            if !healthSync.workouts.isEmpty {
                ForEach(healthSync.workouts.prefix(10)) { workout in
                    WorkoutImportCard(workout: workout, isWorking: healthSync.isWorking) {
                        Task {
                            await healthSync.reimport(workoutId: workout.workoutId, auth: auth, consents: consents)
                        }
                    }
                }
            }
        }
        .refreshable {
            await consents.load()
            await healthSync.catchUpIfEligible(auth: auth, consents: consents)
        }
        .task(id: healthSync.isWorking) {
            longImport = false
            guard healthSync.isWorking else { return }
            do { try await Task.sleep(for: .seconds(30)) } catch { return }
            longImport = true
        }
        .navigationTitle(Text(verbatim: "Apple Health"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private var connectionCard: some View {
        let consentGranted = consents.isGranted(.health_data)
        let connected = consentGranted && healthSync.authorizationState == .requested
        return FjordCard(spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: "Apple Health").font(.manrope(18, relativeTo: .headline))
                    .foregroundStyle(Palette.text).accessibilityAddTraits(.isHeader)
                Spacer()
                StatusBadge(
                    text: statusBadgeKey(consentGranted: consentGranted, connected: connected),
                    color: connected ? Palette.primary : Palette.muted)
            }

            if !consentGranted {
                Text("healthImport.connectPrompt").font(.footnote).foregroundStyle(Palette.muted)
                ConnectHealthButton(auth: auth, consents: consents, healthSync: healthSync)
            } else if healthSync.authorizationState == .unavailable {
                Text("healthImport.unavailable").font(.footnote).foregroundStyle(Palette.muted)
            } else if !connected {
                Text("healthImport.connectPrompt").font(.footnote).foregroundStyle(Palette.muted)
                Button("healthImport.connect") {
                    Task { await healthSync.connect(auth: auth, consents: consents) }
                }
                .buttonStyle(.fjordPrimary)
                .disabled(healthSync.isWorking)
            } else {
                connectedBody
            }
        }
    }

    @ViewBuilder
    private var connectedBody: some View {
        if let summary = statusSummaryText {
            Text(summary).font(.subheadline).foregroundStyle(Palette.text)
        } else {
            Text("healthImport.connectedNote").font(.footnote).foregroundStyle(Palette.muted)
        }
        if healthSync.workouts.isEmpty {
            Text("healthImport.permissionsHint").font(.caption).foregroundStyle(Palette.muted)
        }
        if let lastSync = healthSync.lastCatchUpAt {
            Text("healthImport.lastSync \(lastSync.formatted(date: .abbreviated, time: .shortened))")
                .font(.caption).foregroundStyle(Palette.muted)
        }
        noticeBanner
        Button {
            Task { await healthSync.catchUp(auth: auth, consents: consents) }
        } label: {
            if healthSync.isWorking && longImport {
                Text("healthImport.longImport")
            } else if healthSync.isWorking {
                HStack(spacing: 8) {
                    ProgressView().tint(Palette.onPrimary)
                    Text("healthImport.syncing")
                }
            } else {
                Text("healthImport.syncNow")
            }
        }
        .buttonStyle(.fjordPrimary)
        .disabled(healthSync.isWorking)
        Text("healthImport.foregroundNote").font(.caption).foregroundStyle(Palette.muted)
    }

    @ViewBuilder
    private var noticeBanner: some View {
        switch healthSync.notice {
        case .offline:
            Text("healthImport.error.offline").font(.footnote).foregroundStyle(Palette.secondary)
        case .failed:
            Text("healthImport.error.failed").font(.footnote).foregroundStyle(Palette.danger)
        case .consentRequired:
            Text("healthImport.consentRequired").font(.footnote).foregroundStyle(Palette.danger)
        case .unavailable:
            Text("healthImport.unavailable").font(.footnote).foregroundStyle(Palette.muted)
        case nil:
            EmptyView()
        }
    }

    private var statusSummaryText: LocalizedStringKey? {
        guard let report = healthSync.lastReport, report.status == .completed else { return nil }
        if report.importedCount > 0 {
            return "healthImport.summary.imported \(report.importedCount)"
        }
        if report.updatedCount > 0 {
            return "healthImport.summary.updated \(report.updatedCount)"
        }
        return "healthImport.summary.upToDate"
    }

    private func statusBadgeKey(consentGranted: Bool, connected: Bool) -> LocalizedStringKey {
        if healthSync.authorizationState == .unavailable { return "healthImport.status.unavailable" }
        if connected { return "healthImport.status.requested" }
        return consentGranted ? "settings.notConnected" : "healthImport.status.consentNeeded"
    }
}

extension HealthSyncController {
    /// Starts `connect` (the HealthKit OS dialog, then the import) without waiting for it, so a screen can move on.
    /// The session is captured before the task is queued, so an account switch in between can't redirect it.
    func startConnecting(auth: AuthModel, consents: ConsentsModel) {
        let session = auth.sessionId
        Task { await connect(auth: auth, consents: consents, expectedSession: session) }
    }
}

/// One imported workout card showing sport, start date, distance, and GPS route state (imported, delayed, or indoor).
private struct WorkoutImportCard: View {
    let workout: ImportedWorkoutState
    let isWorking: Bool
    let checkRoute: () -> Void

    var body: some View {
        FjordCard(spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                HStack(spacing: 4) {
                    workout.sport.label
                    Text(verbatim: "·")
                    Text(verbatim: workout.startedAt.formatted(date: .abbreviated, time: .shortened))
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(Palette.primary)
                Spacer()
                routeBadge
            }

            if let distanceText = Self.formatDistance(workout.distanceM, sport: workout.sport) {
                Text(verbatim: distanceText)
                    .font(.manrope(18, relativeTo: .headline))
                    .foregroundStyle(Palette.text)
            }

            switch workout.routeStatus {
            case .delayed:
                Text("healthImport.route.delayedNote").font(.footnote).foregroundStyle(Palette.muted)
                Button("healthImport.route.check", action: checkRoute)
                    .buttonStyle(.fjordSecondary)
                    .disabled(isWorking)
            case .notExpected:
                Text("healthImport.route.noneNote").font(.footnote).foregroundStyle(Palette.muted)
            case .imported:
                Button("healthImport.route.check", action: checkRoute)
                    .buttonStyle(.fjordSecondary)
                    .disabled(isWorking)
            }
        }
    }

    private var routeBadge: some View {
        switch workout.routeStatus {
        case .imported:
            if workout.streamUploaded {
                StatusBadge(text: "healthImport.route.ready", color: Palette.primary)
            } else {
                StatusBadge(text: "healthImport.route.pending", color: Palette.secondary)
            }
        case .delayed:
            StatusBadge(text: "healthImport.route.delayed", color: Palette.secondary)
        case .notExpected:
            StatusBadge(text: "healthImport.route.none", color: Palette.muted)
        }
    }

    static func formatDistance(_ distanceM: Double?, sport: ActivitySport) -> String? {
        guard let distanceM, distanceM > 0 else { return nil }
        if sport == .swim_pool {
            return Measurement(value: distanceM.rounded(), unit: UnitLength.meters).formatted()
        }
        let kilometres = (distanceM / 1000.0 * 100).rounded() / 100
        return Measurement(value: kilometres, unit: UnitLength.kilometers).formatted()
    }
}

extension ActivitySport {
    var label: Text {
        switch self {
        case .run: Text("sport.run")
        case .ride: Text("sport.ride")
        case .hike: Text("sport.hike")
        case .swim_pool: Text("sport.swimPool")
        case .swim_open_water: Text("sport.swimOpenWater")
        case .other: Text("sport.other")
        }
    }
}
