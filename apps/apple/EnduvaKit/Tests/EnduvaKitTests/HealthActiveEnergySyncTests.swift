import Foundation
import Testing

@testable import EnduvaKit

/// Health's daily active energy, as the mock has it, and what it was asked for.
actor MockActiveEnergyStore: HealthActiveEnergyStoring {
    var days: [HealthActiveEnergyDay] = []
    var asked: (start: Date, end: Date)?
    var fails = false

    func dailyActiveEnergy(from start: Date, to end: Date, timeZone _: TimeZone) throws -> [HealthActiveEnergyDay] {
        asked = (start, end)
        if fails { throw CancellationError() }
        return days
    }

    func set(_ days: [HealthActiveEnergyDay]) { self.days = days }
    func setFails(_ fails: Bool) { self.fails = fails }
}

/// Records the uploads; answers with `accepts`.
actor MockActiveEnergyUploader: ActiveEnergyUploading {
    var uploads: [[HealthActiveEnergyDay]] = []
    var accepts = true

    func upload(_ days: [HealthActiveEnergyDay]) -> Bool {
        uploads.append(days)
        return accepts
    }

    func setAccepts(_ accepts: Bool) { self.accepts = accepts }
}

/// A thread-safe Bool for the gate the sync calls.
private final class Gate: @unchecked Sendable {
    private let lock = NSLock()
    private var stored = true
    var open: Bool {
        get { lock.withLock { stored } }
        set { lock.withLock { stored = newValue } }
    }
}

@Suite struct HealthActiveEnergySyncTests {
    let store = MockActiveEnergyStore()
    let uploader = MockActiveEnergyUploader()
    private let gate = Gate()
    /// 2027-01-15 14:00 UTC.
    let now = Date(timeIntervalSince1970: 1_800_021_600)

    func sync() -> HealthActiveEnergySync {
        HealthActiveEnergySync(
            store: store, uploader: uploader, isAllowed: { [gate] in gate.open }, now: { [now] in now },
            timeZone: { .gmt })
    }

    @Test func readsTodayAndTheSixDaysBeforeFromMidnight() async throws {
        await sync().run()
        let asked = try #require(await store.asked)
        #expect(DiaryMath.day(asked.start, timeZone: .gmt) == "2027-01-09")
        #expect(asked.end == now)
        #expect(asked.end.timeIntervalSince(asked.start) == 6 * 86400 + 14 * 3600)
    }

    @Test func sendsWholeKcalOnlyForDaysThatChanged() async {
        let sync = sync()
        await store.set([.init(date: "2027-01-14", kcal: 612.4), .init(date: "2027-01-15", kcal: 230.6)])
        #expect(await sync.run() == 2)
        #expect(
            await uploader.uploads == [[.init(date: "2027-01-14", kcal: 612), .init(date: "2027-01-15", kcal: 231)]])

        // Today's running total grew; yesterday is unchanged.
        await store.set([.init(date: "2027-01-14", kcal: 612.2), .init(date: "2027-01-15", kcal: 410)])
        #expect(await sync.run() == 1)
        #expect(await uploader.uploads.last == [.init(date: "2027-01-15", kcal: 410)])
        #expect(await sync.run() == 0)
        #expect(await uploader.uploads.count == 2)
    }

    @Test func clampsToTheAPIRange() async {
        await store.set([.init(date: "2027-01-15", kcal: 25000), .init(date: "2027-01-14", kcal: -3)])
        await sync().run()
        #expect(
            await uploader.uploads == [[.init(date: "2027-01-15", kcal: 20000), .init(date: "2027-01-14", kcal: 0)]])
    }

    @Test func retriesAFailedUploadOnTheNextRun() async {
        let sync = sync()
        await store.set([.init(date: "2027-01-15", kcal: 300)])
        await uploader.setAccepts(false)
        #expect(await sync.run() == 0)
        await uploader.setAccepts(true)
        #expect(await sync.run() == 1)
    }

    @Test func sendsNothingWithoutDataOrWhenHealthFails() async {
        let sync = sync()
        #expect(await sync.run() == 0)
        await store.setFails(true)
        #expect(await sync.run() == 0)
        #expect(await uploader.uploads.isEmpty)
    }

    @Test func doesNothingWithoutConsentOrAccess() async {
        gate.open = false
        await store.set([.init(date: "2027-01-15", kcal: 300)])
        #expect(await sync().run() == nil)
        #expect(await store.asked == nil)
        #expect(await uploader.uploads.isEmpty)
    }
}
