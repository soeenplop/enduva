import Foundation
import Testing

@testable import EnduvaKit

/// Health's active energy by local day, as the mock has it, and the ranges it was asked for.
actor MockActiveEnergyStore: HealthActiveEnergyStoring {
    var kcal: [Date: Double] = [:]
    var asked: [(start: Date, end: Date)] = []
    var fails = false
    var rest: [Date: Double] = [:]
    func setRest(_ values: [Date: Double]) { rest = values }
    var incomplete: Date?
    func markIncomplete(_ day: Date) { incomplete = day }
    func prepareRestingEnergy() {}
    func restingEnergy(from start: Date, to end: Date) throws -> RestingEnergyRead {
        if incomplete == start { return .incomplete }
        if fails { throw CancellationError() }
        return rest[start].map(RestingEnergyRead.complete) ?? .empty
    }

    func activeEnergy(from start: Date, to end: Date) throws -> Double? {
        asked.append((start, end))
        if fails { throw CancellationError() }
        return kcal[start]
    }

    func set(_ kcal: [Date: Double]) { self.kcal = kcal }
    func setFails(_ fails: Bool) { self.fails = fails }
}

/// Records the uploads; answers with `accepts`. With `hold`, the next upload waits until `release`.
actor MockActiveEnergyUploader: ActiveEnergyUploading {
    var uploads: [[HealthActiveEnergyDay]] = []
    var accepts = true
    var hold = false
    var waiting: CheckedContinuation<Void, Never>?

    func upload(_ days: [HealthActiveEnergyDay]) async -> Bool {
        if hold {
            hold = false
            await withCheckedContinuation { waiting = $0 }
        }
        uploads.append(days)
        return accepts
    }

    func setAccepts(_ accepts: Bool) { self.accepts = accepts }
    func setHold() { hold = true }
    var isWaiting: Bool { waiting != nil }
    func release() {
        waiting?.resume()
        waiting = nil
    }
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
    let berlin = TimeZone(identifier: "Europe/Berlin")!

    func sync() -> HealthActiveEnergySync {
        HealthActiveEnergySync(
            store: store, uploader: uploader, isAllowed: { [gate] in gate.open }, now: { [now] in now },
            timeZone: { .gmt })
    }

    /// Midnight UTC of a day, the GMT sync's day start.
    func midnight(_ day: String) -> Date { DiaryMath.date(day)! }

    @Test func readsTodayAndTheSixDaysBeforeDayByDay() async {
        await sync().run()
        let asked = await store.asked
        #expect(asked.map { DiaryMath.day($0.start, timeZone: .gmt) }.first == "2027-01-09")
        #expect(asked.count == 7)
        #expect(asked.last?.start == midnight("2027-01-15"))
        #expect(asked.last?.end == now)
        #expect(asked.dropLast().allSatisfy { $0.end.timeIntervalSince($0.start) == 86400 })
    }

    @Test func daysFollowCivilMidnightsAcrossDaylightSavingTime() throws {
        // 2027-03-28 (spring forward) has 23 hours in Berlin, 2027-10-31 (fall back) 25.
        let spring = try #require(DiaryMath.date("2027-03-29")).addingTimeInterval(10 * 3600)
        let springDays = HealthActiveEnergySync.ranges(endingAt: spring, days: 3, timeZone: berlin)
        #expect(springDays.map(\.date) == ["2027-03-27", "2027-03-28", "2027-03-29"])
        #expect(springDays[1].end.timeIntervalSince(springDays[1].start) == 23 * 3600)
        #expect(springDays[0].end == springDays[1].start && springDays[1].end == springDays[2].start)
        #expect(DiaryMath.day(springDays[2].start, timeZone: berlin) == "2027-03-29")
        #expect(springDays[2].end == spring)

        let fall = try #require(DiaryMath.date("2027-11-01")).addingTimeInterval(10 * 3600)
        let fallDays = HealthActiveEnergySync.ranges(endingAt: fall, days: 3, timeZone: berlin)
        #expect(fallDays.map(\.date) == ["2027-10-30", "2027-10-31", "2027-11-01"])
        #expect(fallDays[1].end.timeIntervalSince(fallDays[1].start) == 25 * 3600)
        #expect(fallDays[0].end == fallDays[1].start && fallDays[1].end == fallDays[2].start)
    }

    @Test func restingEnergyIncludesSevenCompletedDaysAndSyncsCorrections() async {
        let sync = sync()
        let first = midnight("2027-01-08")
        let today = midnight("2027-01-15")
        await store.set([first: 400, today: 123])
        await store.setRest([first: 2100, today: 670])
        #expect(await sync.run() == 2)
        #expect(
            await uploader.uploads.last == [
                .init(date: "2027-01-08", kcal: nil, restingKcal: 2100), .init(date: "2027-01-15", kcal: 123),
            ])
        await store.setRest([first: 2101])
        #expect(await sync.run() == 1)
    }

    @Test func clearsIncompleteRestButPreservesItOnFailure() async {
        let sync = sync()
        let yesterday = midnight("2027-01-14")
        await store.setRest([yesterday: 2100])
        #expect(await sync.run() == 1)
        await store.setRest([:])
        #expect(await sync.run() == 0)
        await store.setFails(true)
        #expect(await sync.run() == 0)
        await store.setFails(false)
        await store.markIncomplete(yesterday)
        #expect(await sync.run() == 1)
        #expect(await uploader.uploads.last == [.init(date: "2027-01-14", kcal: nil, clearResting: true)])
    }

    @Test func sendsWholeKcalOnlyForDaysThatChanged() async {
        let sync = sync()
        await store.set([midnight("2027-01-14"): 612.4, midnight("2027-01-15"): 230.6])
        #expect(await sync.run() == 2)
        #expect(
            await uploader.uploads == [[.init(date: "2027-01-14", kcal: 612), .init(date: "2027-01-15", kcal: 231)]])

        // Today's running total grew; yesterday is unchanged.
        await store.set([midnight("2027-01-14"): 612.2, midnight("2027-01-15"): 410])
        #expect(await sync.run() == 1)
        #expect(await uploader.uploads.last == [.init(date: "2027-01-15", kcal: 410)])
        #expect(await sync.run() == 0)
        #expect(await uploader.uploads.count == 2)
    }

    @Test func aRunDuringAnUploadReadsAfterItSoTheNewerTotalLands() async throws {
        let sync = sync()
        await store.set([midnight("2027-01-15"): 230])
        await uploader.setHold()
        let first = Task { await sync.run() }
        while await !uploader.isWaiting { await Task.yield() }
        await store.set([midnight("2027-01-15"): 410])
        let second = Task { await sync.run() }
        while await sync.pendingRuns < 2 { await Task.yield() }
        // The second run is queued but hasn't read yet: it waits for the first.
        #expect(await store.asked.count == 7)
        await uploader.release()
        _ = await first.value
        _ = await second.value
        #expect(
            await uploader.uploads == [[.init(date: "2027-01-15", kcal: 230)], [.init(date: "2027-01-15", kcal: 410)]])
    }

    @Test func clampsToTheAPIRange() async {
        await store.set([midnight("2027-01-15"): 25000, midnight("2027-01-14"): -3])
        await sync().run()
        #expect(
            await uploader.uploads == [[.init(date: "2027-01-14", kcal: 0), .init(date: "2027-01-15", kcal: 20000)]])
    }

    @Test func retriesAFailedUploadOnTheNextRun() async {
        let sync = sync()
        await store.set([midnight("2027-01-15"): 300])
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
        await store.set([midnight("2027-01-15"): 300])
        #expect(await sync().run() == nil)
        #expect(await store.asked.isEmpty)
        #expect(await uploader.uploads.isEmpty)
    }
}
