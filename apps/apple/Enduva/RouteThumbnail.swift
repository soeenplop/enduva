import EnduvaKit
import MapKit
import SwiftUI

struct RoutePreviewSource: Sendable {
    var session: UUID?
    var revision = 0
    var enabled = true
    var load: @MainActor @Sendable (UUID) async throws -> [[RoutePoint]]
}

extension EnvironmentValues {
    @Entry var routePreview = RoutePreviewSource { _ in [] }
}

extension View {
    /// Refresh thumbnails and training load together when activity sync finishes.
    @MainActor func activityPreviews(auth: AuthModel, consents: ConsentsModel, syncs: Int) -> some View {
        let session = auth.sessionId
        let source = RoutePreviewSource(
            session: session, revision: syncs, enabled: consents.allowsUse(.health_data)
        ) { id in
            guard consents.allowsUse(.health_data) else { return [] }
            let client = auth.sessionClient(forSession: session)
            return try await APIActivityDetailSource(client: client).routeSegments(activityId: id)
        }
        return environment(\.routePreview, source)
            .environment(\.trainingLoadSyncs, syncs)
    }
}

/// Only visible rows ask for a privacy-filtered route. Never join separate segments across hidden areas.
struct RouteThumbnail: View {
    let item: SyncItem<ActivityData>
    @Environment(\.routePreview) private var source
    @Environment(\.scenePhase) private var phase
    @State private var visible = false
    @State private var segments: [[RoutePoint]] = []
    @State private var loaded: Request?

    private struct Request: Hashable {
        let session: UUID?
        let activity: UUID
        let revision: Int
    }

    var body: some View {
        let sport = item.payload.sport
        let active = source.enabled && visible && phase == .active && !item.pending && sport != .swim_pool
        let request = active ? Request(session: source.session, activity: item.id, revision: source.revision) : nil
        ZStack {
            if segments.isEmpty || !active || loaded != request {
                if sport == .ride || sport == .run || sport == .hike {
                    FjordPhoto(name: sport == .ride ? "pillar-endurance" : "hero-trail-run")
                } else {
                    IconTile(systemName: PlanFormat.icon(.endurance(sport)))
                }
            } else {
                routeMap.id(request)
            }
        }
        .frame(width: 104, height: 74)
        .clipShape(.rect(cornerRadius: 12))
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onScrollVisibilityChange(threshold: 0.01) { visible = $0 }
        .task(id: request) {
            segments = []
            guard let request else { return }
            do {
                try await Task.sleep(for: .milliseconds(150))
                let result = try await source.load(request.activity)
                if !Task.isCancelled {
                    loaded = request
                    segments = result
                }
            } catch {
                // Keep the sport fallback when offline or access is unavailable.
            }
        }
    }

    private var routeMap: some View {
        let lines = segments.map { segment in
            let points = segment.map { CLLocationCoordinate2D(latitude: $0.latitude, longitude: $0.longitude) }
            return MKPolyline(coordinates: points, count: points.count)
        }
        let bounds = lines.reduce(MKMapRect.null) { $0.union($1.boundingMapRect) }
        let padding = max(bounds.width, bounds.height) * 0.16 + 100
        return Map(initialPosition: .rect(bounds.insetBy(dx: -padding, dy: -padding)), interactionModes: []) {
            ForEach(lines.indices, id: \.self) { index in
                MapPolyline(lines[index]).stroke(.white, lineWidth: 5)
                MapPolyline(lines[index]).stroke(Color(red: 0.81, green: 0.31, blue: 0.11), lineWidth: 3)
            }
        }
        .mapStyle(.standard(elevation: .flat, emphasis: .muted, pointsOfInterest: .excludingAll))
    }
}

struct FjordPhoto: View {
    let name: String
    var body: some View {
        Color.clear.overlay { Image(name).resizable().scaledToFill() }
            .clipShape(.rect(cornerRadius: 12)).accessibilityHidden(true)
    }
}

struct EnergyRing: View {
    let fraction: Double
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Circle().stroke(Palette.surfaceStrong, lineWidth: 5)
            .overlay {
                Circle().trim(from: 0, to: min(1, max(0, fraction)))
                    .stroke(Palette.primary, style: .init(lineWidth: 5, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            .frame(width: 32, height: 32).padding(3).accessibilityHidden(true)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.22), value: fraction)
    }
}
