import Foundation
import Network
import os

/// The device's network path, for syncing as soon as a connection is back.
public enum NetworkPath {
    /// Yields each time the device goes from no usable path to one; not for the first path seen.
    public static func reconnects() -> AsyncStream<Void> {
        AsyncStream { continuation in
            let monitor = NWPathMonitor()
            let online = OSAllocatedUnfairLock<Bool?>(initialState: nil)
            monitor.pathUpdateHandler = { @Sendable path in
                let now = path.status == .satisfied
                let was = online.withLock { state in
                    defer { state = now }
                    return state
                }
                if now, was == false { continuation.yield() }
            }
            monitor.start(queue: DispatchQueue(label: "de.enduva.network-path"))
            continuation.onTermination = { _ in monitor.cancel() }
        }
    }
}
