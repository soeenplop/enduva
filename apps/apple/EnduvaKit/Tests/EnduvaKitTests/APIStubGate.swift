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

        /// Returns true once a request for the gated method has reached the server, false if none did within
        /// `timeout`, so a request that never arrives fails the test instead of hanging it.
        func arrived(within timeout: Duration = .seconds(10)) async -> Bool {
            let deadline = ContinuousClock.now + timeout
            while !lock.withLock({ hasArrived }) {
                guard ContinuousClock.now < deadline else { return false }
                try? await Task.sleep(for: .milliseconds(5))
            }
            return true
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
            let now = lock.withLock {
                hasArrived = true
                if !isReleased { held.append(deliver) }
                return isReleased
            }
            if now { deliver() }
        }
    }
}
