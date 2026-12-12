import Foundation
import Testing

@testable import EnduvaKit

/// The photo path of `APIRecognitionSource` (task 3.8d): the recognition is submitted only after its photo arrived.
@Suite struct APIRecognitionSourceTests {
    let server = APIStub.server()
    let id = UUID()
    var source: APIRecognitionSource {
        APIRecognitionSource(client: server.config.api.client { "access" }, admitUpload: { true })
    }

    /// The create's answer: the recognition awaiting its photo, with an upload URL on the stub's host.
    private var created: (status: Int, body: String) {
        let recognition = """
            {"id":"\(id.uuidString.lowercased())","status":"awaiting_upload","source":"ai_photo","text":null,\
            "items":[],"questions":[],"answers":[],"refined":false,"answerable":false,\
            "createdAt":"2026-12-09T10:00:00.000Z"}
            """
        let upload = #"{"url":"https://\#(server.host)/upload","maxBytes":1000000,"contentTypes":["image/jpeg"]}"#
        return (201, #"{"recognition":\#(recognition),"upload":\#(upload)}"#)
    }

    /// The recognition failed with `error`, as the create or submit answers it after the submission deadline.
    private func failed(_ error: String) -> String {
        """
        {"id":"\(id.uuidString.lowercased())","status":"failed","error":"\(error)","source":"ai_photo","text":null,\
        "items":[],"questions":[],"answers":[],"refined":false,"answerable":false,\
        "createdAt":"2026-12-09T10:00:00.000Z"}
        """
    }

    /// #479: a replayed create past the deadline is `expired`, so the queue keeps the photo.
    @Test func aCreatePastTheDeadlineIsExpired() async {
        server.answers["POST"] = (201, #"{"recognition":\#(failed("upload_missing"))}"#)
        await #expect(throws: RecognitionProblem.expired) {
            try await source.start(id: id, text: nil, photo: Data([0xFF, 0xD8]))
        }
        #expect(server.request?.path == "/v1/ai/nutrition/recognitions")
    }

    @Test func aSubmitPastTheDeadlineIsExpired() async {
        server.answers["POST"] = created
        server.answers["PUT"] = (200, "")
        let submit = "/v1/ai/nutrition/recognitions/\(id.uuidString.lowercased())/submit"
        server.pathAnswers[submit] = (202, failed("upload_missing"))
        await #expect(throws: RecognitionProblem.expired) {
            try await source.start(id: id, text: nil, photo: Data([0xFF, 0xD8]))
        }
        #expect(server.request?.path == submit)
    }

    @Test func otherFailuresAreReturnedAsTheyAre() async throws {
        server.answers["POST"] = (201, #"{"recognition":\#(failed("photo_missing"))}"#)
        let recognition = try await source.start(id: id, text: nil, photo: Data([0xFF, 0xD8]))
        #expect(recognition.status == .failed && recognition.error == .photo_missing)
    }

    @Test func failedUploadIsNotSubmitted() async {
        server.answers["POST"] = created
        for failure in [(503, "{}"), (400, #"{"statusCode":"400","error":"InvalidRequest"}"#)] {
            server.answers["PUT"] = failure
            await #expect(throws: RecognitionProblem.unavailable) {
                try await source.start(id: id, text: nil, photo: Data([0xFF, 0xD8]))
            }
            // The PUT was the last request: no submit followed it.
            #expect(server.request?.method == "PUT")
            #expect(server.request?.path == "/upload")
        }
    }

    @Test func duplicateUploadGoesOnToSubmit() async {
        server.answers["POST"] = created
        server.answers["PUT"] = (400, #"{"statusCode":"409","error":"Duplicate","message":"exists"}"#)
        _ = try? await source.start(id: id, text: nil, photo: Data([0xFF, 0xD8]))
        #expect(server.request?.method == "POST")
        #expect(server.request?.path == "/v1/ai/nutrition/recognitions/\(id.uuidString.lowercased())/submit")
    }

    @Test(arguments: [false, true])
    func stopsAnInFlightUploadWhenAccessEnds(signOut: Bool) async throws {
        server.answers["POST"] = created
        server.answers["PUT"] = (200, "{}")
        let upload = server.gate("PUT")
        defer { upload.release() }
        let queue = RecognitionQueue(directory: nil)
        _ = try await queue.enqueue(text: nil, photo: Data([0xFF, 0xD8]), meal: .lunch, date: "2026-12-08")
        _ = try await queue.enqueue(text: "Soup", photo: nil, meal: .lunch, date: "2026-12-08")
        let finished = APIStub.Gate()
        let drain = Task {
            await queue.sendAll(via: source)
            finished.hold {}
        }
        try #require(await upload.arrived())
        if signOut {
            await queue.close()
        } else {
            await queue.dropUnsent()
        }
        // The send must finish through cancellation while the server is still holding the upload response.
        #expect(await finished.arrived(within: .seconds(2)))
        upload.release()
        await drain.value
        #expect(server.request?.method == "PUT")
        #expect(await queue.all().isEmpty)
    }
}

/// In the API suite: recognition's access from the consents (task 3.8d). Only a loaded withdrawal deletes the queue.
extension APIClientTests {
    private static func consents(health: Bool, ai: Bool) -> String {
        let list = [("health_data", health), ("ai_nutrition", ai)].map { purpose, granted in
            let version = granted ? #""2026-11-draft""# : "null"
            return #"{"purpose":"\#(purpose)","granted":\#(granted),"consentVersion":\#(version),"#
                + #""grantedAt":null,"currentVersion":"2026-11-draft"}"#
        }
        return #"{"consents":[\#(list.joined(separator: ","))]}"#
    }

    @Test func recognitionAccessIsUnknownUntilTheConsentsLoad() async {
        let consents = ConsentsModel(auth: model)
        // Before the first load, and after one that failed offline: the queue waits.
        #expect(consents.recognitionAccess(sessionActive: true) == .unknown)
        server.answer = (503, #"{"type":"about:blank","title":"x","status":503,"code":"database_unavailable"}"#)
        await consents.load()
        #expect(consents.recognitionAccess(sessionActive: true) == .unknown)

        server.answer = (200, Self.consents(health: true, ai: false))
        await consents.load()
        #expect(consents.recognitionAccess(sessionActive: true) == .withdrawn)
        #expect(consents.recognitionAccess(sessionActive: false) == .unknown)
        server.answer = (200, Self.consents(health: true, ai: true))
        await consents.load()
        #expect(consents.recognitionAccess(sessionActive: true) == .allowed)
    }

    /// After a cold launch offline the consents are unknown; once the device is online again, the queue's drain reads
    /// them first, so the waiting requests go.
    @Test func reloadsUnknownConsentsBeforeTheQueueIsSent() async {
        let consents = ConsentsModel(auth: model)
        server.answer = (503, #"{"type":"about:blank","title":"x","status":503,"code":"database_unavailable"}"#)
        await consents.load()
        #expect(consents.recognitionAccess(sessionActive: true) == .unknown)

        server.answer = (200, Self.consents(health: true, ai: true))
        #expect(await consents.reloadedRecognitionAccess(sessionActive: { true }) == .allowed)
        // Without the session nothing is read.
        let signedOut = ConsentsModel(auth: model)
        #expect(await signedOut.reloadedRecognitionAccess(sessionActive: { false }) == .unknown)
        #expect(!signedOut.loaded)
    }
}
