#if DEBUG
    import EnduvaKit
    import Observation
    import SwiftUI

    /// The UI tests' strength launch (`-ui-test-workout-fixtures`): the strength screens on an in-memory sync store
    /// and an in-memory server that starts offline, without sign-in or a real server. A fixture-only button
    /// reconnects it, so a test can log a workout offline and watch it sync.
    enum WorkoutFixtures {
        static let launchArgument = "-ui-test-workout-fixtures"
        /// Together with `launchArgument`: two finished bench press workouts a week apart, for the progress screen.
        static let historyArgument = "-ui-test-workout-history"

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
            private let engine: SyncEngine

            init() {
                let engine: SyncEngine
                do {
                    engine = try SyncEngine(
                        container: SyncEngine.inMemoryContainer(), account: UUID(), transport: server)
                } catch {
                    fatalError("The fixture's in-memory store failed: \(error)")
                }
                self.engine = engine
                let status = status
                model = WorkoutModel(
                    logger: WorkoutLogger(engine: engine), catalog: ExerciseCatalog(remote: Search(), file: nil),
                    sync: {
                        _ = await engine.sync()
                        status.pending = (try? await engine.pendingCount()) ?? -1
                    })
            }

            /// A finished set of the seeded history.
            struct SeedSet {
                let kind: WorkoutSetKind
                let weightKg: Double
                let reps: Int

                init(_ kind: WorkoutSetKind, _ weightKg: Double, _ reps: Int) {
                    (self.kind, self.weightKg, self.reps) = (kind, weightKg, reps)
                }
            }

            /// Bench press 14 days ago (80 × 8, 90 × 5) and 7 days ago (warm-up 40 × 10, 100 × 5), both finished.
            func seedHistory() async {
                let bench = exercises[0]
                await model.catalog.remember([bench])
                let sessions: [(days: Double, sets: [SeedSet])] = [
                    (14, [SeedSet(.normal, 80, 8), SeedSet(.normal, 90, 5)]),
                    (7, [SeedSet(.warmup, 40, 10), SeedSet(.normal, 100, 5)]),
                ]
                for session in sessions {
                    let at = Date.now.addingTimeInterval(-session.days * 86_400)
                    let logger = WorkoutLogger(engine: engine, now: { at })
                    do {
                        let workout = try await logger.start(title: "Push")
                        let exercise = try await logger.addExercise(bench.id, to: workout)
                        for _ in session.sets.dropFirst() { _ = try await logger.addSet(to: exercise) }
                        let logged = try await logger.workout(workout)?.sets ?? []
                        for (set, values) in zip(logged, session.sets) {
                            var data = set.data
                            (data.kind, data.weightKg, data.reps) = (values.kind, values.weightKg, values.reps)
                            try await logger.updateSet(set.id, data)
                            try await logger.setCompleted(set.id, true)
                        }
                        try await logger.finish(workout)
                    } catch {
                        fatalError("The fixture's history failed: \(error)")
                    }
                }
                await model.load()
            }

            func reconnect() async {
                await server.connect()
                await model.refresh()
            }
        }

        struct StrengthFixtureView: View {
            @State private var harness = Harness()
            private let seedHistory = ProcessInfo.processInfo.arguments.contains(WorkoutFixtures.historyArgument)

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
                        .task {
                            if seedHistory { await harness.seedHistory() }
                        }
                }
            }
        }
    }
#endif
