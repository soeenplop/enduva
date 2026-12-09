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
}
