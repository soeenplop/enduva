import Foundation
import Testing
import os

@testable import EnduvaKit

@Suite struct HealthKitVo2maxTests {
    private let baseNow = Date(timeIntervalSince1970: 1_800_050_000)

    private func sample(_ value: Double, id: UUID = UUID(), zone: String? = "Europe/Berlin") -> HealthKitVo2maxSample {
        HealthKitVo2maxSample(
            id: id, measuredAt: baseNow.addingTimeInterval(-3600), timeZoneIdentifier: zone, value: value)
    }

    private func makeImporter(
        store: MockHealthKitStore, server: FakeSyncServer, consent: Bool = true, pageSize: Int = 50
    ) throws -> (HealthKitImporter, SyncEngine) {
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: server, now: { baseNow })
        let importer = HealthKitImporter(
            healthStore: store, syncEngine: engine, streamTransport: MockActivityStreamTransport(),
            stateStore: InMemoryHealthKitImportStateStore(), hasHealthDataConsent: { consent },
            options: HealthKitImportOptions(pageSize: pageSize), now: { baseNow })
        return (importer, engine)
    }

    @Test func mapsASampleToAnAppleHealthReading() throws {
        let id = UUID()
        let reading = try #require(HealthKitVo2maxMapper.reading(sample(48.3, id: id)))
        #expect(reading.value == 48.3)
        #expect(reading.source == .apple_health)
        #expect(reading.timeZone == "Europe/Berlin")
        #expect(reading.externalId == id.uuidString.lowercased())
        #expect(reading.measuredAt == baseNow.addingTimeInterval(-3600))
    }

    @Test func fallsBackToTheDeviceTimeZoneAndSkipsValuesTheAPIRejects() throws {
        let paris = try #require(TimeZone(identifier: "Europe/Paris"))
        #expect(
            HealthKitVo2maxMapper.reading(sample(40, zone: nil), fallbackTimeZone: paris)?.timeZone == "Europe/Paris")
        #expect(
            HealthKitVo2maxMapper.reading(sample(40, zone: "Not/AZone"), fallbackTimeZone: paris)?.timeZone
                == "Europe/Paris")
        #expect(HealthKitVo2maxMapper.reading(sample(9.9)) == nil)
        #expect(HealthKitVo2maxMapper.reading(sample(100.1)) == nil)
        #expect(HealthKitVo2maxMapper.reading(sample(.nan)) == nil)
    }

    @Test func importsEachSampleOnceUnderItsHealthKitId() async throws {
        let store = MockHealthKitStore()
        let server = FakeSyncServer()
        let (importer, engine) = try makeImporter(store: store, server: server, pageSize: 2)
        let ids = [UUID(), UUID(), UUID()]
        for (index, id) in ids.enumerated() { await store.addVo2max(sample(45 + Double(index), id: id)) }

        #expect(await importer.catchUp().status == .completed)
        let items = try await engine.items(Vo2maxReadingEntity.self)
        #expect(Set(items.map(\.id)) == Set(ids))
        #expect(await server.rows.keys.filter { $0.entity == Vo2maxReadingEntity.key }.count == 3)

        // The same sample again (e.g. a reset anchor on a fresh install) creates nothing new.
        await store.addVo2max(sample(45, id: ids[0]))
        #expect(await importer.catchUp().status == .completed)
        #expect(try await engine.items(Vo2maxReadingEntity.self).count == 3)
        #expect(try await engine.pendingCount() == 0)
    }

    @Test func deletesTheReadingOfADeletedSample() async throws {
        let store = MockHealthKitStore()
        let (importer, engine) = try makeImporter(store: store, server: FakeSyncServer())
        let id = UUID()
        await store.addVo2max(sample(50, id: id))
        _ = await importer.catchUp()
        await store.deleteVo2max(id)
        await store.deleteVo2max(UUID())  // never imported: nothing to delete

        #expect(await importer.catchUp().status == .completed)
        #expect(try await engine.rowState(Vo2maxReadingEntity.self, id: id) == .deleted)
    }

    @Test func readsNothingWithoutHealthDataConsent() async throws {
        let store = MockHealthKitStore()
        let (importer, engine) = try makeImporter(store: store, server: FakeSyncServer(), consent: false)
        await store.addVo2max(sample(50))

        #expect(await importer.catchUp().status == .consentRequired)
        #expect(try await engine.items(Vo2maxReadingEntity.self).isEmpty)
    }

    @Test func stopsAPageOnceConsentIsWithdrawn() async throws {
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: FakeSyncServer(),
            now: { baseNow })
        // Consent holds for the first write only: withdrawn while the page is being stored.
        let checks = OSAllocatedUnfairLock(initialState: 0)
        let importer = HealthKitImporter(
            healthStore: MockHealthKitStore(), syncEngine: engine, streamTransport: MockActivityStreamTransport(),
            stateStore: InMemoryHealthKitImportStateStore(),
            hasHealthDataConsent: {
                checks.withLock { count in
                    count += 1
                    return count == 1
                }
            }, now: { baseNow })
        let page = HealthKitAnchoredVo2maxPage(samples: [sample(45), sample(46), sample(47)], newAnchorData: nil)

        await #expect(throws: HealthKitImportError.consentRequired) { try await importer.storeVo2max(page) }
        #expect(try await engine.items(Vo2maxReadingEntity.self).map(\.payload.value) == [45])
        #expect(try await engine.pendingCount() == 1)
    }

    @Test func keepsSyncingWorkoutsWhenTheVo2maxQueryFails() async throws {
        let store = MockHealthKitStore()
        let stateStore = InMemoryHealthKitImportStateStore()
        let engine = try SyncEngine(
            container: SyncEngine.inMemoryContainer(), account: account, transport: FakeSyncServer(),
            now: { baseNow })
        let importer = HealthKitImporter(
            healthStore: store, syncEngine: engine, streamTransport: MockActivityStreamTransport(),
            stateStore: stateStore, hasHealthDataConsent: { true }, now: { baseNow })
        await store.addWorkout(
            HealthKitWorkoutRecord(
                id: UUID(), sportKind: .running, isIndoor: false, startedAt: baseNow.addingTimeInterval(-7200),
                endedAt: baseNow.addingTimeInterval(-5400), activeDurationS: 1800, timeZoneIdentifier: "Europe/Berlin",
                totalDistanceM: 5000, totalEnergyKcal: 360, deviceName: "Apple Watch"))
        await store.addVo2max(sample(50))
        await store.setFailVo2maxQuery(true)

        #expect(await importer.catchUp().status == .completed)
        #expect(try await engine.items(ActivityEntity.self).count == 1)
        #expect(try await engine.pendingCount() == 0)
        #expect(try stateStore.load().vo2maxAnchorData == nil)

        // The next pass retries from the unchanged anchor.
        await store.setFailVo2maxQuery(false)
        #expect(await importer.catchUp().status == .completed)
        #expect(try await engine.items(Vo2maxReadingEntity.self).count == 1)
    }

    @Test func treatsVo2maxWritesAsHealthData() {
        func mutation(_ op: SyncOp) -> SyncMutation {
            SyncMutation(
                mutationId: UUID(), entity: Vo2maxReadingEntity.key, entityId: UUID(), op: op, baseVersion: nil,
                payload: nil, clientTime: baseNow)
        }
        #expect(HealthDataSendGate.carriesHealthData([mutation(.upsert)]))
        #expect(!HealthDataSendGate.carriesHealthData([mutation(.delete)]))
    }
}
