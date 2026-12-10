import Foundation

/// The activity metadata a user edits, as the web's edit panel: title, sport, RPE, description and private notes.
/// The limits are the API's (`ActivityData` in `packages/contracts`), counted in UTF-16 code units like the server.
public struct ActivityEdit: Equatable, Sendable {
    public static let titleLimit = 200
    public static let textLimit = 4000
    public static let rpeValues = Array(1...10)

    /// A field the API would refuse.
    public enum Problem: Equatable, Sendable {
        case titleTooLong
        case descriptionTooLong
        case privateNotesTooLong
    }

    public var title: String
    public var sport: ActivitySport
    public var rpe: Int?
    public var description: String
    public var privateNotes: String
    private let original: ActivityData

    /// The form's start: the activity's current values, an empty text for an unset one.
    public init(_ activity: ActivityData) {
        original = activity
        title = activity.title ?? ""
        sport = activity.sport
        rpe = activity.rpe
        description = activity.description ?? ""
        privateNotes = activity.privateNotes ?? ""
    }

    /// What keeps the edit from being saved, in the form's order.
    public var problems: [Problem] {
        var problems: [Problem] = []
        if Self.length(title) > Self.titleLimit { problems.append(.titleTooLong) }
        if Self.length(description) > Self.textLimit { problems.append(.descriptionTooLong) }
        if Self.length(privateNotes) > Self.textLimit { problems.append(.privateNotesTooLong) }
        return problems
    }

    public var hasChanges: Bool { applied(to: original) != original }

    /// Applies only fields changed since the form opened to the current activity. Changed texts are trimmed
    /// and blank ones cleared, as on the web. A changed RPE outside 1–10 is cleared too.
    public func applied(to activity: ActivityData) -> ActivityData {
        var result = activity
        if Self.clean(title) != original.title.flatMap(Self.clean) { result.title = Self.clean(title) }
        if sport != original.sport { result.sport = sport }
        let cleanedRPE = Self.cleanRPE(rpe)
        if cleanedRPE != Self.cleanRPE(original.rpe) { result.rpe = cleanedRPE }
        if Self.clean(description) != original.description.flatMap(Self.clean) {
            result.description = Self.clean(description)
        }
        if Self.clean(privateNotes) != original.privateNotes.flatMap(Self.clean) {
            result.privateNotes = Self.clean(privateNotes)
        }
        return result
    }

    /// The saved text's length in UTF-16 code units, as the server counts it.
    private static func length(_ text: String) -> Int { clean(text)?.utf16.count ?? 0 }

    private static func cleanRPE(_ rpe: Int?) -> Int? {
        rpe.flatMap { rpeValues.contains($0) ? $0 : nil }
    }

    private static func clean(_ text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}
