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
