import CoreLocation
import Foundation
import HealthKit
import Testing

@testable import EnduvaKit

private let baseStart = Date(timeIntervalSince1970: 1_800_000_000)

@Suite struct HealthKitMappingTests {
    @Test func streamPayloadEncodesContractFormatAndGzipRoundTrips() throws {
        let payload = ActivityStreamPayload(
            time: [0, 1, 2],
            lat: [52.5, 52.5001, nil],
            lng: [13.4, 13.4001, nil],
            heartRate: [142, nil, 148]
        )
        #expect(payload.isValid)
        let jsonData = try payload.encodedJSON()
        let jsonObject = try #require(try JSONSerialization.jsonObject(with: jsonData) as? [String: Any])
        #expect(jsonObject["format"] as? String == "enduva-stream-1")
        #expect(jsonObject["power"] == nil)
        #expect(jsonObject["cadence"] == nil)

        let gzip = try payload.encodedGzip()
        #expect(gzip.prefix(2) == Data([0x1F, 0x8B]))
        let inflated = try Gzip.decompress(gzip)
        let decoded = try JSONDecoder().decode(ActivityStreamPayload.self, from: inflated)
        #expect(decoded == payload)
    }

    @Test func streamValidationRejectsMismatchedColumnsAndDecreasingDistance() {
        let badTime = ActivityStreamPayload(time: [0, 2, 2])
        #expect(!badTime.isValid)
        let missingLng = ActivityStreamPayload(time: [0, 1], lat: [52.5, 52.6], lng: nil)
        #expect(!missingLng.isValid)
        let decreasingDist = ActivityStreamPayload(time: [0, 1, 2], distance: [0, 100, 90])
        #expect(!decreasingDist.isValid)
    }

    @Test func mapsOutdoorRunWithRouteHRSplitsAndPauses() {
        let workoutId = UUID()
        let mapped = HealthKitWorkoutMapper.map(
            record: makeOutdoorRunRecord(id: workoutId), samples: makeOutdoorRunSamples())
        #expect(mapped != nil)
        #expect(mapped?.activity.sport == .run && mapped?.activity.subType == nil)
        #expect(
            mapped?.activity.source == .healthkit && mapped?.activity.externalId == workoutId.uuidString.lowercased())
        #expect(mapped?.activity.durationS == 1800 && mapped?.activity.movingTimeS == 1740)
        #expect(mapped?.activity.distanceM == 6000 && mapped?.activity.energyKcal == 420)
        #expect(mapped?.activity.avgHeartRate == (150 + 162 + 170) / 3.0 && mapped?.activity.maxHeartRate == 170)
        #expect(mapped?.activity.maxSpeedMps == 3.6 && mapped?.activity.avgCadence == 176)
        #expect(mapped?.activity.laps.count == 2)
        #expect(mapped?.activity.laps[0].kind == .auto_km && mapped?.activity.laps[0].avgHeartRate == 156)
        #expect(mapped?.activity.laps[1].kind == .device_lap)
        #expect(mapped?.expectedRoute == true && mapped?.hasRoute == true)
        #expect(mapped?.stream?.isValid == true && mapped?.stream?.lat?.compactMap(\.self).count == 2)
    }

    private func makeOutdoorRunRecord(id: UUID) -> HealthKitWorkoutRecord {
        let events = [
            HealthKitWorkoutEvent(
                kind: .segment, startDate: baseStart, endDate: baseStart.addingTimeInterval(300), distanceM: 1000),
            HealthKitWorkoutEvent(
                kind: .lap, startDate: baseStart.addingTimeInterval(300), endDate: baseStart.addingTimeInterval(900),
                distanceM: 2000),
            HealthKitWorkoutEvent(
                kind: .pause, startDate: baseStart.addingTimeInterval(900), endDate: baseStart.addingTimeInterval(960)),
            HealthKitWorkoutEvent(
                kind: .resume, startDate: baseStart.addingTimeInterval(960),
                endDate: baseStart.addingTimeInterval(960)),
        ]
        return HealthKitWorkoutRecord(
            id: id, sportKind: .running, isIndoor: false, startedAt: baseStart,
            endedAt: baseStart.addingTimeInterval(1800), activeDurationS: 1740, timeZoneIdentifier: "Europe/Berlin",
            totalDistanceM: 6000, totalEnergyKcal: 420, deviceName: "Apple Watch Ultra", events: events)
    }

    private func makeOutdoorRunSamples() -> HealthKitWorkoutSamples {
        HealthKitWorkoutSamples(
            locations: [
                HealthKitLocationPoint(
                    timestamp: baseStart, latitude: 52.5200, longitude: 13.4050, altitude: 35, speed: 3.4),
                HealthKitLocationPoint(
                    timestamp: baseStart.addingTimeInterval(60), latitude: 52.5218, longitude: 13.4050, altitude: 55,
                    speed: 3.6),
            ],
            heartRateBpm: [
                HealthKitQuantityPoint(startDate: baseStart.addingTimeInterval(10), value: 150),
                HealthKitQuantityPoint(startDate: baseStart.addingTimeInterval(100), value: 162),
                HealthKitQuantityPoint(startDate: baseStart.addingTimeInterval(400), value: 170),
            ],
            cadencePerMin: [HealthKitQuantityPoint(startDate: baseStart.addingTimeInterval(10), value: 176)]
        )
    }

    @Test func mapsPoolSwimLapsRideIndoorAndSkipsEnduvaWorkouts() {
        let swimRecord = HealthKitWorkoutRecord(
            id: UUID(),
            sportKind: .swimming(.pool),
            startedAt: baseStart,
            endedAt: baseStart.addingTimeInterval(600),
            totalDistanceM: 500,
            lapLengthM: 25,
            events: [
                HealthKitWorkoutEvent(
                    kind: .lap, startDate: baseStart, endDate: baseStart.addingTimeInterval(30), lapLengthM: 25),
                HealthKitWorkoutEvent(
                    kind: .lap, startDate: baseStart.addingTimeInterval(30), endDate: baseStart.addingTimeInterval(62)),
            ]
        )
        let swim = HealthKitWorkoutMapper.map(record: swimRecord, samples: .empty)
        #expect(swim?.activity.sport == .swim_pool)
        #expect(swim?.expectedRoute == false)
        #expect(swim?.activity.laps.count == 2)
        #expect(swim?.activity.laps.allSatisfy { $0.kind == .pool_length && $0.distanceM == 25 } == true)

        let indoorRun = HealthKitWorkoutRecord(
            id: UUID(), sportKind: .running, isIndoor: true,
            startedAt: baseStart, endedAt: baseStart.addingTimeInterval(1200))
        let indoor = HealthKitWorkoutMapper.map(record: indoorRun, samples: .empty)
        #expect(indoor?.activity.sport == .run && indoor?.activity.subType == "indoor")
        #expect(indoor?.expectedRoute == false)

        let rideRecord = HealthKitWorkoutRecord(
            id: UUID(), sportKind: .cycling, startedAt: baseStart, endedAt: baseStart.addingTimeInterval(3600))
        let rideSamples = HealthKitWorkoutSamples(
            cadencePerMin: [HealthKitQuantityPoint(startDate: baseStart, value: 88)],
            powerWatts: [HealthKitQuantityPoint(startDate: baseStart, value: 215)]
        )
        let ride = HealthKitWorkoutMapper.map(record: rideRecord, samples: rideSamples)
        #expect(ride?.activity.sport == .ride && ride?.stream?.power?.first == 215)

        let walk = HealthKitWorkoutRecord(
            id: UUID(), sportKind: .walking, startedAt: baseStart, endedAt: baseStart.addingTimeInterval(900))
        #expect(HealthKitWorkoutMapper.map(record: walk, samples: .empty, includeWalkingAsHike: false) == nil)
        let mappedWalk = HealthKitWorkoutMapper.map(record: walk, samples: .empty, includeWalkingAsHike: true)
        #expect(mappedWalk?.activity.sport == .hike && mappedWalk?.activity.subType == "walking")

        let enduvaOwned = HealthKitWorkoutRecord(
            id: UUID(), sportKind: .running, startedAt: baseStart, endedAt: baseStart.addingTimeInterval(600),
            isEnduvaOriginated: true)
        #expect(HealthKitWorkoutMapper.map(record: enduvaOwned, samples: .empty) == nil)
    }

    @Test func mapsOtherSportsWithTheirSubtypeAndLeavesStrengthOut() throws {
        func kind(_ type: HKWorkoutActivityType, brand: String? = nil, source: String? = nil) -> HealthKitSportKind {
            HealthKitSDKConverter.makeWorkoutRecord(
                HealthKitSDKConverter.RawWorkoutInput(
                    id: UUID(), activityType: type, interval: DateInterval(start: baseStart, duration: 5400),
                    activeDurationS: 5400, metadata: brand.map { [HKMetadataKeyWorkoutBrandName: $0] } ?? [:],
                    totalDistanceM: nil, totalEnergyKcal: nil, deviceName: nil, events: [], sourceName: source)
            ).sportKind
        }
        // HealthKit has no padel type: padel apps log another one, their name tells.
        #expect(kind(.racquetball, brand: "Padel Pro") == .other("padel"))
        #expect(kind(.tennis, source: "My PADEL Tracker") == .other("padel"))
        #expect(kind(.tennis, brand: "Court Sports", source: "My Padel Tracker") == .other("padel"))
        #expect(kind(.tennis, brand: "", source: "My Padel Tracker") == .other("padel"))
        #expect(kind(.tennis, brand: "Court Sports", source: "Workout") == .other("tennis"))
        #expect(kind(.tennis) == .other("tennis"))
        #expect(kind(.highIntensityIntervalTraining) == .other("hiit"))
        #expect(kind(.tableTennis) == .other("table_tennis"))
        #expect(kind(.archery) == .other("other"))
        #expect(kind(.traditionalStrengthTraining) == .strength)
        #expect(kind(.functionalStrengthTraining, brand: "Padel") == .strength)

        let padel = HealthKitWorkoutRecord(
            id: UUID(), sportKind: .other("padel"), startedAt: baseStart, endedAt: baseStart.addingTimeInterval(5400))
        let samples = HealthKitWorkoutSamples(
            heartRateBpm: [HealthKitQuantityPoint(startDate: baseStart.addingTimeInterval(60), value: 140)])
        let mapped = try #require(HealthKitWorkoutMapper.map(record: padel, samples: samples))
        #expect(mapped.activity.sport == .other && mapped.activity.subType == "padel")
        #expect(mapped.activity.avgHeartRate == 140 && mapped.expectedRoute == false)

        let strength = HealthKitWorkoutRecord(
            id: UUID(), sportKind: .strength, startedAt: baseStart, endedAt: baseStart.addingTimeInterval(3600))
        #expect(HealthKitWorkoutMapper.map(record: strength, samples: .empty) == nil)
    }

    @Test func convertsRealHealthKitAndCoreLocationObjects() {
        let start = baseStart
        let workoutId = UUID()
        let lapEvent = HKWorkoutEvent(
            type: .lap, dateInterval: DateInterval(start: start, duration: 300),
            metadata: [HKMetadataKeyLapLength: HKQuantity(unit: .meter(), doubleValue: 25)])
        let record = HealthKitSDKConverter.makeWorkoutRecord(
            HealthKitSDKConverter.RawWorkoutInput(
                id: workoutId, activityType: .swimming,
                interval: DateInterval(start: start, end: start.addingTimeInterval(1800)), activeDurationS: 1800,
                metadata: [
                    HKMetadataKeySwimmingLocationType: HKWorkoutSwimmingLocationType.pool.rawValue,
                    HKMetadataKeyLapLength: HKQuantity(unit: .meter(), doubleValue: 25),
                    HKMetadataKeyTimeZone: "Europe/Berlin",
                ],
                totalDistanceM: 1000, totalEnergyKcal: 310, deviceName: "Apple Watch", events: [lapEvent]))
        #expect(record.id == workoutId && record.sportKind == .swimming(.pool) && record.lapLengthM == 25)
        #expect(record.timeZoneIdentifier == "Europe/Berlin" && record.events.count == 1)

        let location = CLLocation(
            coordinate: CLLocationCoordinate2D(latitude: 52.52, longitude: 13.405), altitude: 42.0,
            horizontalAccuracy: 5.0, verticalAccuracy: 3.0, course: 0, speed: 3.5,
            timestamp: start.addingTimeInterval(10))
        let point = HealthKitSDKConverter.locationPoint(from: location)
        #expect(point.latitude == 52.52 && point.longitude == 13.405 && point.altitude == 42.0 && point.speed == 3.5)

        let bpmUnit = HKUnit.count().unitDivided(by: .minute())
        let hrSample = HKQuantitySample(
            type: HKQuantityType(.heartRate), quantity: HKQuantity(unit: bpmUnit, doubleValue: 158),
            start: start.addingTimeInterval(5), end: start.addingTimeInterval(5))
        #expect(HealthKitSDKConverter.quantityPoint(from: hrSample, unit: bpmUnit).value == 158)
    }
}

@Suite struct APIActivityStreamTransportTests {
    let server = APIStub.server()
    var transport: APIActivityStreamTransport {
        APIActivityStreamTransport(client: server.config.api.client { "access" })
    }

    @Test func uploadsGzipStreamAndMapsErrorStatuses() async throws {
        let activityId = UUID()
        let gzip = try ActivityStreamPayload(time: [0, 1], heartRate: [140, 145]).encodedGzip()
        server.answer = (
            200,
            #"{"sampleCount":2,"durationS":1,"channels":["heartRate"],"preview":{},"routePolyline":null,"splits":[],"updatedAt":"2026-12-01T10:00:00.000Z"}"#
        )
        try await transport.upload(activityId: activityId, gzipData: gzip)
        #expect(server.request?.method == "PUT")
        #expect(server.request?.path == "/v1/activities/\(activityId.uuidString.lowercased())/streams")
        #expect(server.authorization == "Bearer access")

        let problem = { (status: Int, code: String) in
            (status, #"{"type":"about:blank","title":"x","status":\#(status),"code":"\#(code)"}"#)
        }
        server.answer = problem(401, "unauthorized")
        await #expect(throws: ActivityStreamUploadError.signedOut) {
            try await transport.upload(activityId: activityId, gzipData: gzip)
        }
        server.answer = problem(403, "consent_required")
        await #expect(throws: ActivityStreamUploadError.consentRequired) {
            try await transport.upload(activityId: activityId, gzipData: gzip)
        }
        server.answer = problem(404, "not_found")
        await #expect(throws: ActivityStreamUploadError.notFound) {
            try await transport.upload(activityId: activityId, gzipData: gzip)
        }
        server.answer = problem(413, "payload_too_large")
        await #expect(throws: ActivityStreamUploadError.payloadTooLarge) {
            try await transport.upload(activityId: activityId, gzipData: gzip)
        }
        server.answer = problem(503, "unavailable")
        await #expect(throws: ActivityStreamUploadError.unavailable) {
            try await transport.upload(activityId: activityId, gzipData: gzip)
        }
    }

    @Test func readsExistingRemoteStreamWithSparseSamples() async throws {
        let activityId = UUID()
        server.answer = (
            200,
            #"{ "format": "enduva-stream-1", "time": [0, 5, 10], "heartRate": [150, null, 160] }"#
        )
        let stream = try await transport.existingStream(activityId: activityId)
        #expect(stream == ActivityStreamPayload(time: [0, 5, 10], heartRate: [150, nil, 160]))
        #expect(server.request?.method == "GET")
        #expect(server.request?.path == "/v1/activities/\(activityId.uuidString.lowercased())/streams")
    }

    @Test func readsExistingRemoteStreamMetadataFromActivityDetail() async throws {
        let activityId = UUID()
        server.answer = (200, activityDetail(activityId: activityId, streams: streamMetadata))
        let info = try await transport.existingStreamInfo(activityId: activityId)
        #expect(
            info
                == RemoteActivityStreamInfo(
                    channels: ["lat", "lng", "heartRate"], sampleCount: 42, hasRoutePolyline: true))
    }
}

extension APIActivityStreamTransportTests {
    @Test func returnsNilWhenMissingStreamHasNoMetadata() async throws {
        let activityId = UUID()
        let detailPath = stubMissingStream(activityId: activityId, streams: "null")

        let stream = try await transport.existingStream(activityId: activityId)

        #expect(stream == nil)
        #expect(server.request?.path == detailPath)
    }

    @Test func throwsUnavailableWhenMissingStreamStillHasMetadata() async {
        let activityId = UUID()
        let detailPath = stubMissingStream(activityId: activityId, streams: streamMetadata)

        await #expect(throws: ActivityStreamUploadError.unavailable) {
            try await transport.existingStream(activityId: activityId)
        }
        #expect(server.request?.path == detailPath)
    }

    private func stubMissingStream(activityId: UUID, streams: String) -> String {
        let detailPath = "/v1/activities/\(activityId.uuidString.lowercased())"
        server.pathAnswers = [
            detailPath + "/streams": (
                404, #"{"type":"about:blank","title":"Not Found","status":404,"code":"not_found"}"#
            ),
            detailPath: (200, activityDetail(activityId: activityId, streams: streams)),
        ]
        return detailPath
    }

    private var streamMetadata: String {
        #"{"sampleCount":42,"durationS":1800,"channels":["lat","lng","heartRate"],"preview":{},"#
            + #""routePolyline":"_p~iF~ps|U","splits":[],"updatedAt":"2026-12-01T10:00:00.000Z"}"#
    }

    private func activityDetail(activityId: UUID, streams: String) -> String {
        #"{"id":"\#(activityId.uuidString.lowercased())","version":1,"sport":"run","subType":null,"#
            + #""startedAt":"2026-12-01T10:00:00.000Z","timeZone":"Europe/Berlin","durationS":1800,"movingTimeS":1800,"#
            + #""distanceM":5000,"elevationGainM":null,"avgHeartRate":150,"maxHeartRate":170,"avgSpeedMps":2.8,"#
            + #""maxSpeedMps":3.5,"avgCadence":null,"energyKcal":300,"rpe":null,"title":null,"description":null,"#
            + #""privateNotes":null,"source":"healthkit","externalId":"abc","device":null,"pace":null,"#
            + #""createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z","laps":[],"#
            + #""streams":\#(streams)}"#
    }
}
