#if DEBUG
    import EnduvaKit
    import Observation
    import SwiftUI

    /// The UI tests' strength launch (`-ui-test-workout-fixtures`): the strength screens on an in-memory sync store
    /// and an in-memory server that starts offline, without sign-in or a real server. A fixture-only button
    /// reconnects it, so a test can log a workout offline and watch it sync.
    enum WorkoutFixtures {
        static let launchArgument = "-ui-test-workout-fixtures"

        nonisolated static let exercises = [
            ExerciseInfo(id: UUID(uuidString: "0193A1B2-0000-7000-8000-0000000000B1")!, name: "Bench Press"),
            ExerciseInfo(id: UUID(uuidString: "0193A1B2-0000-7000-8000-0000000000B2")!, name: "Back Squat"),
        ]

        struct Search: ExerciseSearching {
            func search(_ query: String) async throws -> [ExerciseInfo] {
                exercises.filter { query.isEmpty || $0.name.localizedStandardContains(query) }
            }
        }

        /// Applies every mutation while online; unreachable while offline.
        actor Server: SyncTransport {
            var online = false
            func connect() { online = true }

            func push(_ mutations: [SyncMutation]) async throws(SyncTransportError) -> [SyncResult] {
                guard online else { throw .unavailable }
                return mutations.map {
                    SyncResult(
                        mutationId: $0.mutationId, status: .applied, version: ($0.baseVersion ?? 0) + 1, record: nil)
                }
            }
            func pull(cursor: String?, limit _: Int) async throws(SyncTransportError) -> SyncChanges {
                guard online else { throw .unavailable }
                return SyncChanges(changes: [], cursor: cursor ?? "0", hasMore: false)
            }
            func snapshot(page _: String?) async throws(SyncTransportError) -> SyncSnapshotPage {
                throw .unavailable
            }
        }

        /// How many changes wait to be sent, after the last sync.
        @MainActor @Observable
        final class Status {
            var pending = 0
        }

        /// The store, its server and the strength model on them.
        @MainActor
        final class Harness {
            let server = Server()
            let status = Status()
            let model: WorkoutModel

            init() {
                let engine: SyncEngine
                do {
                    engine = try SyncEngine(
                        container: SyncEngine.inMemoryContainer(), account: UUID(), transport: server)
                } catch {
                    fatalError("The fixture's in-memory store failed: \(error)")
                }
                let status = status
                model = WorkoutModel(
                    logger: WorkoutLogger(engine: engine), catalog: ExerciseCatalog(remote: Search(), file: nil),
                    sync: {
                        _ = await engine.sync()
                        status.pending = (try? await engine.pendingCount()) ?? -1
                    })
            }

            func reconnect() async {
                await server.connect()
                await model.refresh()
            }
        }

        struct StrengthFixtureView: View {
            @State private var harness = Harness()

            var body: some View {
                NavigationStack {
                    StrengthView(model: harness.model)
                        .safeAreaInset(edge: .top) {
                            HStack {
                                Text(verbatim: "pending \(harness.status.pending)").accessibilityIdentifier(
                                    "fixture.pending")
                                Spacer()
                                Button {
                                    Task { await harness.reconnect() }
                                } label: {
                                    Text(verbatim: "Reconnect")
                                }
                                .accessibilityIdentifier("fixture.reconnect")
                            }
                            .font(.caption).padding(.horizontal, 16)
                        }
                }
            }
        }
    }
#endif
