import Foundation

extension APIStub {
    /// Calls `deliver` once `gate` is released if there is one, else after `delay`.
    static func deliver(after delay: TimeInterval, or gate: Gate?, _ deliver: @escaping @Sendable () -> Void) {
        if let gate {
            gate.hold(deliver)
        } else if delay > 0 {
            DispatchQueue.global().asyncAfter(deadline: .now() + delay, execute: deliver)
        } else {
            deliver()
        }
    }

    /// Holds back the answers to one HTTP method until the test releases them, so a test decides exactly when a
    /// response lands instead of racing a delay (#419).
    final class Gate: @unchecked Sendable {
        private let lock = NSLock()
        private var hasArrived = false
        private var isReleased = false
        private var held: [@Sendable () -> Void] = []
        private var waiters: [CheckedContinuation<Void, Never>] = []

        /// Returns once a request for the gated method has reached the server.
        func arrived() async {
            await withCheckedContinuation { (waiter: CheckedContinuation<Void, Never>) in
                let now = lock.withLock {
                    if hasArrived { return true }
                    waiters.append(waiter)
                    return false
                }
                if now { waiter.resume() }
            }
        }

        /// Delivers the held answers and every later one at once.
        func release() {
            let answers = lock.withLock {
                isReleased = true
                defer { held = [] }
                return held
            }
            answers.forEach { $0() }
        }

        func hold(_ deliver: @escaping @Sendable () -> Void) {
            let (now, arrivals) = lock.withLock {
                hasArrived = true
                defer { waiters = [] }
                if !isReleased { held.append(deliver) }
                return (isReleased, waiters)
            }
            arrivals.forEach { $0.resume() }
            if now { deliver() }
        }
    }
}
