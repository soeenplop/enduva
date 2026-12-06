import Synchronization

/// Counts the Watch's sessions (task 2.8b): a session that ends (the wipe) starts a new generation. Work begun under an
/// earlier generation (an exercise lookup, a HealthKit start awaiting authorization, a store read) checks its ticket
/// when it resumes and drops its result instead of writing it into the next session.
public final class SessionGeneration: Sendable {
    private let value = Mutex(0)

    public init() {}

    /// A ticket for the current generation.
    public var ticket: SessionTicket { SessionTicket(generation: self, value: value.withLock { $0 }) }

    /// Ends the current generation. Returns only after a write running under `ifCurrent` is done, so deleting the
    /// session's data afterwards can't race it.
    public func advance() { value.withLock { $0 += 1 } }

    fileprivate func ifCurrent<T>(_ ticket: Int, _ body: () throws -> T) rethrows -> T? {
        try value.withLock { current in current == ticket ? try body() : nil }
    }
}

/// The generation some work started in.
public struct SessionTicket: Sendable {
    let generation: SessionGeneration
    let value: Int

    /// A ticket of its own generation, never ended (tests, fixtures).
    public static var unbound: SessionTicket { SessionGeneration().ticket }

    public var isCurrent: Bool { generation.ifCurrent(value) { true } ?? false }

    /// Runs `body` only while the generation is current, holding off its end until `body` is done; nil once ended.
    @discardableResult
    public func ifCurrent<T>(_ body: () throws -> T) rethrows -> T? { try generation.ifCurrent(value, body) }
}
