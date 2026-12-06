/// Runs one piece of async work at a time: a caller that arrives while it runs gets the running work's result instead
/// of starting it again (e.g. two finishes of the same workout session, task 2.8b).
@MainActor
public final class SingleFlight<Value: Sendable> {
    private var running: Task<Value, Never>?

    public init() {}

    public var isRunning: Bool { running != nil }

    public func run(_ work: @escaping @MainActor () async -> Value) async -> Value {
        if let running { return await running.value }
        let task = Task { await work() }
        running = task
        let value = await task.value
        running = nil
        return value
    }
}

/// Runs async work one at a time per key: work for a key starts only once the work queued before it for that key is
/// done, e.g. every Health save decision for one workout (task 2.9), so two callers never both look up and then write.
@MainActor
public final class KeyedSerial<Key: Hashable & Sendable> {
    private var tails: [Key: Task<Void, Never>] = [:]

    nonisolated public init() {}

    public func run<Value: Sendable>(
        _ key: Key, _ work: @escaping @MainActor () async throws -> Value
    ) async throws -> Value {
        let previous = tails[key]
        let task = Task { @MainActor in
            await previous?.value
            return try await work()
        }
        let tail = Task { @MainActor in _ = try? await task.value }
        tails[key] = tail
        defer { if tails[key] == tail { tails[key] = nil } }
        return try await task.value
    }
}
