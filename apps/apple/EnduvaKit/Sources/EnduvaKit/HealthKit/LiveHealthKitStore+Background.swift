import Foundation
import HealthKit

extension LiveHealthKitStore: HealthKitBackgroundDelivering {
    public func observeWorkouts(_ onChange: @escaping @Sendable (_ completion: @escaping @Sendable () -> Void) -> Void)
    {
        guard isAvailable else { return }
        let query = HKObserverQuery(sampleType: HKObjectType.workoutType(), predicate: nil) { _, completion, error in
            // An error (e.g. no access yet) has nothing to import; HealthKit still waits for the completion handler.
            guard error == nil else { return completion() }
            // HealthKit's completion handler may be called from any thread.
            nonisolated(unsafe) let done = completion
            onChange { done() }
        }
        store.execute(query)
    }

    public func setBackgroundDelivery(enabled: Bool) async throws {
        guard isAvailable else { return }
        if enabled {
            try await store.enableBackgroundDelivery(for: HKObjectType.workoutType(), frequency: .immediate)
        } else {
            try await store.disableBackgroundDelivery(for: HKObjectType.workoutType())
        }
    }
}
