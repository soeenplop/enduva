/// Whether AI meal recognition may run (task 3.8d): it needs the session and both consents (health data, AI
/// nutrition). Requests kept on the device are deleted only when a consent is known to be withdrawn; while the
/// consents load, or can't be read offline, they wait.
public enum RecognitionAccess: Sendable, Equatable {
    case allowed
    case unknown
    case withdrawn
}

extension ConsentsModel {
    /// The purposes a recognition needs.
    public static let recognitionPurposes: [ConsentPurpose] = [.health_data, .ai_nutrition]

    /// Recognition's access for a session: unknown while it isn't active (signing out deletes the queue anyway).
    public func recognitionAccess(sessionActive: Bool) -> RecognitionAccess {
        guard sessionActive else { return .unknown }
        if Self.recognitionPurposes.allSatisfy(allowsUse) { return .allowed }
        return Self.recognitionPurposes.contains(where: isWithdrawn) ? .withdrawn : .unknown
    }

    /// Recognition's access after reading the consents again while they are unknown, e.g. they failed to load
    /// offline and the device is back online, so the queue waiting for them is sent.
    @discardableResult
    public func reloadedRecognitionAccess(sessionActive: () -> Bool) async -> RecognitionAccess {
        if sessionActive(), recognitionAccess(sessionActive: true) == .unknown { await load() }
        return recognitionAccess(sessionActive: sessionActive())
    }
}
