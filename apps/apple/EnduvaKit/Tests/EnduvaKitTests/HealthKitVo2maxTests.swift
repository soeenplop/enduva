import Foundation
import Testing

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
