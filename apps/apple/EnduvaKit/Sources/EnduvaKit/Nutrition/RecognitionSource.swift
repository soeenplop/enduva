import EnduvaAPIClient
import Foundation

public typealias AiRecognition = Components.Schemas.AiRecognition
public typealias AiRecognitionItem = Components.Schemas.AiRecognitionItem
public typealias AiRecognitionDish = Components.Schemas.AiRecognitionDish
public typealias AiRecognitionMatch = Components.Schemas.AiRecognitionMatch
public typealias AiRecognitionQuestion = Components.Schemas.AiRecognitionQuestion
public typealias AiRecognitionAnswer = Components.Schemas.AiRecognitionAnswer

/// Why a recognition request didn't work.
public enum RecognitionProblem: Error, Equatable, Sendable, Codable {
    /// Offline, signed out or an unexpected answer: worth a retry later; a queued request stays queued.
    case unavailable
    /// No health-data consent (`consent_required`, or the send gate refused).
    case consentRequired
    /// No AI nutrition consent (`ai_consent_required`).
    case aiConsentRequired
    /// Today's AI quota is used up.
    case quotaExceeded
    /// AI is switched off on the server.
    case notConfigured
    /// The recognition is gone or can't take answers any more.
    case notFound
    /// The photo didn't reach the server before the recognition's submission deadline (`upload_missing`). The photo
    /// is still on the device: a retry starts a new recognition with it.
    case expired
}

/// The AI food recognition API (task 3.8a): create, upload the photo and submit, poll, answer. A protocol, so tests
/// and fixtures can answer without a server or a model.
public protocol RecognitionRemote: Sendable {
    /// `POST /v1/ai/nutrition/recognitions` with the client's `id`, then for a photo its upload and `…/{id}/submit`.
    /// Returns the recognition, pending once it is queued on the server. Safe to retry with the same id: the server
    /// returns the recognition it made, and a submitted one isn't uploaded again.
    func start(id: UUID, text: String?, photo: Data?) async throws(RecognitionProblem) -> AiRecognition
    /// `GET /v1/ai/nutrition/recognitions/{id}`.
    func recognition(_ id: String) async throws(RecognitionProblem) -> AiRecognition
    /// `POST /v1/ai/nutrition/recognitions/{id}/answers`: queues the refinement.
    func answer(_ id: String, _ answers: [AiRecognitionAnswer]) async throws(RecognitionProblem) -> AiRecognition
}

/// `RecognitionRemote` over the API. The create, submit and answers pass the health-data send gate
/// (`HealthDataSendGate`) in the client; the photo goes to the signed upload URL with a plain `PUT`, so `admitUpload`
/// checks the session and the consents again right before it.
public struct APIRecognitionSource: RecognitionRemote {
    private let client: Client
    private let session: URLSession
    private let admitUpload: @Sendable () async -> Bool

    public init(
        client: Client, session: URLSession = .shared, admitUpload: @escaping @Sendable () async -> Bool
    ) {
        self.client = client
        self.session = session
        self.admitUpload = admitUpload
    }

    public func start(id: UUID, text: String?, photo: Data?) async throws(RecognitionProblem) -> AiRecognition {
        guard !Task.isCancelled else { throw .unavailable }
        let created = try await create(id: id, text: text, photo: photo != nil)
        // A retry of a recognition already submitted gets it back as it is, unless it expired waiting for its photo.
        guard let photo, created.recognition.status == .awaiting_upload else {
            return try Self.checkedNotExpired(created.recognition)
        }
        // Without a URL on a retry, the photo is uploaded already (Storage refuses a second one): submit it.
        if let upload = created.upload {
            guard let url = URL(string: upload.url) else { throw .unavailable }
            guard await admitUpload() else { throw .consentRequired }
            guard !Task.isCancelled else { throw .unavailable }
            try await put(photo, to: url)
        }
        guard !Task.isCancelled else { throw .unavailable }
        return try Self.checkedNotExpired(await submit(created.recognition.id))
    }

    /// A photo recognition that failed with `upload_missing` never got its photo: `expired`, so the queue keeps the
    /// photo for a new attempt instead of treating the request as sent.
    static func checkedNotExpired(_ recognition: AiRecognition) throws(RecognitionProblem) -> AiRecognition {
        if recognition.status == .failed, recognition.error == .upload_missing { throw .expired }
        return recognition
    }

    /// `POST /v1/ai/nutrition/recognitions` with the client's id: a new recognition, or the one a retry made before.
    private func create(id: UUID, text: String?, photo: Bool) async throws(RecognitionProblem)
        -> Components.Schemas.AiRecognitionUpload
    {
        let output: Operations.createAiRecognition.Output
        do {
            output = try await client.createAiRecognition(
                // The review groups dishes (#612), so ask for them.
                body: .json(.init(text: text, photo: photo, id: id.uuidString.lowercased(), dishes: true)))
        } catch {
            throw Self.problem(error)
        }
        switch output {
        case .created(let ok):
            guard case .json(let body) = ok.body else { throw .unavailable }
            return body
        case .forbidden(let forbidden): throw Self.problem(code: try? forbidden.body.application_problem_plus_json.code)
        case .tooManyRequests(let tooMany):
            throw Self.problem(code: try? tooMany.body.application_problem_plus_json.code)
        case .serviceUnavailable(let unavailable):
            throw Self.problem(code: try? unavailable.body.application_problem_plus_json.code)
        // The id is taken by another recognition: retrying can't help.
        case .conflict: throw .notFound
        default: throw .unavailable
        }
    }

    public func recognition(_ id: String) async throws(RecognitionProblem) -> AiRecognition {
        let output: Operations.getAiRecognition.Output
        do { output = try await client.getAiRecognition(path: .init(id: id)) } catch { throw Self.problem(error) }
        switch output {
        case .ok(let ok):
            guard case .json(let body) = ok.body else { throw .unavailable }
            return body
        case .forbidden: throw .consentRequired
        case .notFound: throw .notFound
        default: throw .unavailable
        }
    }

    public func answer(_ id: String, _ answers: [AiRecognitionAnswer]) async throws(RecognitionProblem)
        -> AiRecognition
    {
        let output: Operations.answerAiRecognition.Output
        do {
            output = try await client.answerAiRecognition(path: .init(id: id), body: .json(.init(answers: answers)))
        } catch {
            throw Self.problem(error)
        }
        switch output {
        case .accepted(let ok):
            guard case .json(let body) = ok.body else { throw .unavailable }
            return body
        case .forbidden(let forbidden): throw Self.problem(code: try? forbidden.body.application_problem_plus_json.code)
        case .tooManyRequests(let tooMany):
            throw Self.problem(code: try? tooMany.body.application_problem_plus_json.code)
        case .serviceUnavailable(let unavailable):
            throw Self.problem(code: try? unavailable.body.application_problem_plus_json.code)
        case .notFound, .conflict: throw .notFound
        default: throw .unavailable
        }
    }

    private func submit(_ id: String) async throws(RecognitionProblem) -> AiRecognition {
        let output: Operations.submitAiRecognition.Output
        do { output = try await client.submitAiRecognition(path: .init(id: id)) } catch { throw Self.problem(error) }
        switch output {
        case .accepted(let ok):
            guard case .json(let body) = ok.body else { throw .unavailable }
            return body
        case .forbidden(let forbidden): throw Self.problem(code: try? forbidden.body.application_problem_plus_json.code)
        case .serviceUnavailable(let unavailable):
            throw Self.problem(code: try? unavailable.body.application_problem_plus_json.code)
        default: throw .unavailable
        }
    }

    private func put(_ photo: Data, to url: URL) async throws(RecognitionProblem) {
        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        request.setValue("image/jpeg", forHTTPHeaderField: "Content-Type")
        do {
            let (body, response) = try await session.upload(for: request, from: photo)
            guard let http = response as? HTTPURLResponse else { throw RecognitionProblem.unavailable }
            guard (200..<300).contains(http.statusCode) || Self.isDuplicate(http.statusCode, body) else {
                throw RecognitionProblem.unavailable
            }
        } catch {
            throw .unavailable
        }
    }

    /// Storage's answer to a photo already there (`400` with `"error": "Duplicate"`, or `409`): uploaded by an attempt
    /// whose answer was lost, so the submit goes on. Any other `400` is a failed upload.
    static func isDuplicate(_ status: Int, _ body: Data) -> Bool {
        struct Answer: Decodable { let error: String? }
        if status == 409 { return true }
        return status == 400 && (try? JSONDecoder().decode(Answer.self, from: body))?.error == "Duplicate"
    }

    static func problem(_ error: any Error) -> RecognitionProblem {
        unwrapAPIClientError(error) is HealthDataSendGate.Refused ? .consentRequired : .unavailable
    }

    /// The problem codes the recognition endpoints answer with; any other (e.g. `rate_limited`) is worth a retry.
    static func problem(code: String?) -> RecognitionProblem {
        switch code {
        case "consent_required": .consentRequired
        case "ai_consent_required": .aiConsentRequired
        case "ai_quota_exceeded": .quotaExceeded
        case "ai_unavailable": .notConfigured
        default: .unavailable
        }
    }
}
