import Foundation
import Testing

@testable import EnduvaKit

private let activity = ActivityData(
    sport: .run, startedAt: Date(timeIntervalSince1970: 1_795_996_800), timeZone: "UTC", durationS: 3600,
    distanceM: 10_000, rpe: 6, title: "Morning run", privateNotes: "Knee felt fine", source: .healthkit, laps: [])

@Suite struct ActivityEditTests {
    @Test func startsFromTheActivitysValues() {
        let edit = ActivityEdit(activity)
        #expect(edit.title == "Morning run" && edit.sport == .run && edit.rpe == 6)
        #expect(edit.description.isEmpty && edit.privateNotes == "Knee felt fine")
        #expect(!edit.hasChanges)
        #expect(edit.applied(to: activity) == activity)
    }

    @Test func whitespaceOnlyEditsLeaveRefreshedMetadataIntact() {
        var edit = ActivityEdit(activity)
        edit.title = "  Morning run "
        edit.description = "  "
        var refreshed = activity
        refreshed.title = "Afternoon run"
        refreshed.description = "Updated description"
        #expect(!edit.hasChanges)
        #expect(edit.applied(to: refreshed) == refreshed)
    }

    @Test func trimsTextsAndClearsBlankOnes() {
        var edit = ActivityEdit(activity)
        edit.title = "  Lake loop \n"
        edit.description = "Easy pace"
        edit.privateNotes = "   "
        edit.sport = .hike
        edit.rpe = nil
        let saved = edit.applied(to: activity)
        #expect(saved.title == "Lake loop" && saved.description == "Easy pace" && saved.privateNotes == nil)
        #expect(saved.sport == .hike && saved.rpe == nil)
        // Measurements and the source stay as they were.
        #expect(saved.distanceM == 10_000 && saved.durationS == 3600 && saved.source == .healthkit)
    }

    @Test func refusesTextsOverTheAPIsLimits() {
        var edit = ActivityEdit(activity)
        edit.title = String(repeating: "a", count: 200)
        edit.description = String(repeating: "b", count: 4000)
        #expect(edit.problems.isEmpty)
        // Surrounding whitespace is trimmed before counting.
        edit.title += "  "
        #expect(edit.problems.isEmpty)
        edit.title += "a"
        edit.description += "b"
        edit.privateNotes = String(repeating: "c", count: 4001)
        #expect(edit.problems == [.titleTooLong, .descriptionTooLong, .privateNotesTooLong])
    }

    @Test func countsLikeTheServerInUTF16Units() {
        var edit = ActivityEdit(activity)
        // 100 emoji are 100 characters but 200 UTF-16 units: at the limit. One more is over it.
        edit.title = String(repeating: "🏃", count: 100)
        #expect(edit.problems.isEmpty)
        edit.title += "🏃"
        #expect(edit.problems == [.titleTooLong])
    }

    @Test(arguments: [nil, 0] as [Int?])
    func equivalentNormalizedRPELeavesRefreshedRPEIntact(originalRPE: Int?) {
        var original = activity
        original.rpe = originalRPE
        var edit = ActivityEdit(original)
        edit.rpe = 11
        #expect(!edit.hasChanges)
        #expect(edit.applied(to: activity).rpe == activity.rpe)
    }

    @Test func clearsAnRPEOutsideOneToTen() {
        var edit = ActivityEdit(activity)
        edit.rpe = 11
        #expect(edit.applied(to: activity).rpe == nil)
        edit.rpe = 10
        #expect(edit.applied(to: activity).rpe == 10)
    }
}
