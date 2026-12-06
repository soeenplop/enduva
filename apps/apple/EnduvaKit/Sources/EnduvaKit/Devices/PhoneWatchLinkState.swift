import Foundation

/// The iPhone's sign-out for the Watch, kept until WatchConnectivity has accepted it (ADR-0005 → Revocation): a sign-out
/// before the session activated, or an application-context update that failed, is published again later instead of
/// lost. It keeps the original time, so a retry never wipes a Watch linked after it.
@MainActor
public final class WatchSignOutOutbox {
    static let pendingKey = "enduva.phone.pendingWatchSignOut"
    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    /// The sign-out not yet handed to WatchConnectivity.
    public var pending: Date? { defaults.object(forKey: Self.pendingKey) as? Date }

    /// Records a sign-out at `at`; a later one replaces an earlier one.
    public func record(_ at: Date) {
        if pending.map({ at > $0 }) ?? true { defaults.set(at, forKey: Self.pendingKey) }
    }

    /// Hands the pending sign-out to `publish` (which throws if WatchConnectivity can't take it now) and forgets it only
    /// once that worked.
    public func flush(_ publish: (WatchLinkMessage) throws -> Void) {
        guard let at = pending else { return }
        do {
            try publish(.signedOut(at: at))
        } catch {
            return
        }
        // A newer sign-out recorded meanwhile stays pending.
        if pending == at { defaults.removeObject(forKey: Self.pendingKey) }
    }
}

/// When the iPhone hands the Watch a link code (ADR-0005 → On the Watch): only in a short window the user opens on the
/// iPhone, by signing in or with "Connect Apple Watch", and only **one code per window**. A Watch asking outside it, or
/// after the window's code went out, gets none. So a revoked or wiped Watch that reconnects stays signed out until the
/// user links it again, also when it was revoked (from any device) while the window that linked it is still open.
@MainActor
public final class WatchLinkWindow {
    public static let duration: TimeInterval = 120
    private let now: () -> Date
    private var closesAt: Date?
    /// Counts opens and closes, so a failed issue doesn't reopen a window the user or a sign-out changed meanwhile.
    private var generation = 0

    public init(now: @escaping () -> Date = Date.init) {
        self.now = now
    }

    public var isOpen: Bool { closesAt.map { now() < $0 } ?? false }

    /// The user asked on the iPhone to link a Watch.
    public func open() {
        generation += 1
        closesAt = now().addingTimeInterval(Self.duration)
    }

    /// The session ended: no more codes until the user acts again.
    public func close() {
        generation += 1
        closesAt = nil
    }

    /// Creates the window's code with `create`, or `.unavailable` if the window isn't open. The first request takes the
    /// window, so concurrent and later requests get `.unavailable`. If the window was opened or closed meanwhile (e.g. a
    /// sign-out during the request), a created code is dropped and never reaches the Watch. Only if `create` yields no
    /// code (the API couldn't be reached) does the window stay open as before, unless it was opened or closed meanwhile.
    public func issue(_ create: @MainActor () async -> WatchLinkMessage) async -> WatchLinkMessage {
        guard isOpen, let closing = closesAt else { return .unavailable }
        closesAt = nil
        let taken = generation
        let message = await create()
        guard generation == taken else { return .unavailable }
        if case .link = message { return message }
        closesAt = closing
        return message
    }
}
