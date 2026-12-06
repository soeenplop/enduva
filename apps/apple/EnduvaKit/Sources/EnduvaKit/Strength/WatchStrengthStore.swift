import EnduvaAPIClient
import Foundation

/// The Watch's strength data (task 2.8b): the account's own sync store on the Watch, opened offline with the account id
/// from its device session's token, and synced straight with the API under that session (ADR-0005), with or without
/// the iPhone. A workout logged with the phone off waits in the outbox; its client-generated ids and mutation ids make
/// every retry idempotent, so a later sync never duplicates it (ADR-0004). Health data leaves the Watch only while the
/// health-data consent is known to be given; otherwise it stays queued.
@MainActor
public final class WatchStrengthStore {
    /// What the store opens for one account and session.
    public struct Backend: Sendable {
        public let engine: SyncEngine
        public let catalog: ExerciseCatalog

        public init(engine: SyncEngine, catalog: ExerciseCatalog) {
            self.engine = engine
            self.catalog = catalog
        }
    }

    /// Opens the account's backend with the session's client; `canPush` gates every push batch and `ticket` ends with
    /// the session.
    public typealias Open = (
        _ account: UUID, _ client: Client, _ canPush: @escaping @Sendable ([SyncMutation]) async -> Bool,
        _ ticket: SessionTicket
    ) throws -> Backend

    /// The open store, bound to one session: another session never reads or sends it.
    public struct Opened: Sendable {
        public let account: UUID
        public let session: UUID
        public let logger: WorkoutLogger
        public let catalog: ExerciseCatalog
        /// Ends when the session does: async work checks it before it applies a result.
        public let ticket: SessionTicket
    }

    /// Advanced by every wipe; shared with the recorder so a HealthKit start pending at the wipe is dropped.
    public let generation: SessionGeneration
    private let auth: AuthModel
    private let consents: ConsentsModel
    private let defaults: UserDefaults
    private let openBackend: Open
    private let deleteData: (UUID) -> Void
    private var opened: Opened?

    /// The account whose data is on the Watch, so a wipe finds it even before the store was opened in this launch.
    static let accountKey = "enduva.watch.storeAccount"

    public init(
        auth: AuthModel, consents: ConsentsModel, defaults: UserDefaults = .standard,
        generation: SessionGeneration = SessionGeneration(),
        open: @escaping Open = WatchStrengthStore.live, deleteData: @escaping (UUID) -> Void = WatchStrengthStore.delete
    ) {
        self.generation = generation
        self.auth = auth
        self.consents = consents
        self.defaults = defaults
        openBackend = open
        self.deleteData = deleteData
    }

    /// The account's store on disk, sent with the API client of the session.
    nonisolated public static func live(
        account: UUID, client: Client, canPush: @escaping @Sendable ([SyncMutation]) async -> Bool,
        ticket: SessionTicket
    ) throws -> Backend {
        let engine = try SyncEngine(
            container: SyncEngine.container(account: account), account: account,
            transport: APISyncTransport(client: client), canPush: canPush)
        let catalog = ExerciseCatalog(
            remote: APIExerciseSearch(client: client), file: try? ExerciseCatalog.file(account: account),
            ticket: ticket)
        return Backend(engine: engine, catalog: catalog)
    }

    /// Deletes the account's sync store and exercise names.
    nonisolated public static func delete(account: UUID) {
        try? SyncEngine.deleteStore(account: account)
        if let file = try? ExerciseCatalog.file(account: account) { try? FileManager.default.removeItem(at: file) }
    }

    /// The store of the current session, opened on first use; nil while signed out.
    public func open() -> Opened? {
        let session = auth.sessionId
        guard auth.isSessionActive(session), let account = auth.accountId else { return nil }
        if let opened, opened.session == session, opened.account == account { return opened }
        let (auth, consents) = (auth, consents)
        let isActive: @Sendable () async -> Bool = { await MainActor.run { auth.isSessionActive(session) } }
        let hasConsent: @Sendable () async -> Bool = {
            await MainActor.run { auth.isSessionActive(session) && consents.allowsUse(.health_data) }
        }
        let canPush: @Sendable ([SyncMutation]) async -> Bool = { batch in
            guard await isActive() else { return false }
            return HealthDataSendGate.carriesHealthData(batch) ? await hasConsent() : true
        }
        let client = auth.sessionClient(
            forSession: session,
            admit: HealthDataSendGate.admission(isSessionActive: isActive, hasConsent: hasConsent))
        let ticket = generation.ticket
        guard let backend = try? openBackend(account, client, canPush, ticket) else { return nil }
        defaults.set(account.uuidString, forKey: Self.accountKey)
        let opened = Opened(
            account: account, session: session, logger: WorkoutLogger(engine: backend.engine), catalog: backend.catalog,
            ticket: ticket)
        self.opened = opened
        return opened
    }

    /// Reads the consent, sends the outbox and pulls (routines from the iPhone or the web, among others). A `401`
    /// ends the session, which wipes the Watch. Nil while signed out.
    @discardableResult
    public func sync() async -> SyncOutcome? {
        guard let opened = open() else { return nil }
        await consents.load()
        guard auth.isSessionActive(opened.session) else { return nil }
        let outcome = await opened.logger.engine.sync()
        if outcome == .signedOut { auth.sessionRejected(opened.session) }
        return outcome
    }

    /// The session ended (the iPhone's wipe, a revoked device, a refresh Auth refused): forgets the store and deletes
    /// the account's data on the Watch, unsent changes included, which ADR-0005 accepts for a revoked device.
    public func wipe() {
        let account = opened?.account ?? defaults.string(forKey: Self.accountKey).flatMap(UUID.init(uuidString:))
        if let engine = opened?.logger.engine { Task { await engine.cancelRunningSync() } }
        opened = nil
        // First: work of the ended session that resumes later drops its result, and a catalog write in progress is
        // done before the file is deleted.
        generation.advance()
        defaults.removeObject(forKey: Self.accountKey)
        if let account { deleteData(account) }
    }
}
