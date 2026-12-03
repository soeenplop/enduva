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

    /// The form's start: the activity's current values, an empty text for an unset one.
    public init(_ activity: ActivityData) {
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

    /// `activity` with these fields. Texts are trimmed and a blank one is cleared (`nil`), as on the web; an RPE
    /// outside 1–10 is cleared too. Every other field is kept, so the result is the whole payload a sync upsert
    /// sends.
    public func applied(to activity: ActivityData) -> ActivityData {
        var result = activity
        result.title = Self.clean(title)
        result.sport = sport
        result.rpe = rpe.flatMap { Self.rpeValues.contains($0) ? $0 : nil }
        result.description = Self.clean(description)
        result.privateNotes = Self.clean(privateNotes)
        return result
    }

    /// The saved text's length in UTF-16 code units, as the server counts it.
    private static func length(_ text: String) -> Int { clean(text)?.utf16.count ?? 0 }

    private static func clean(_ text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}
