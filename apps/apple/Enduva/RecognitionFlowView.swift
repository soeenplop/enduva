import EnduvaKit
import SwiftUI

/// One recognition request after it was started: waiting for a connection, being recognised (polled), the
/// clarifying questions, then the review of its items.
struct RecognitionFlowView: View {
    let center: RecognitionCenter
    @State var request: RecognitionRequest
    var destination: RecognitionDestination = .diary

    @Environment(\.dismiss) private var dismiss
    @State private var recognition: AiRecognition?
    @State private var problem: RecognitionProblem?
    @State private var skippedQuestions = false
    /// Bumped to poll again, e.g. after the answers queued a refinement.
    @State private var round = 0

    var body: some View {
        content
            .navigationTitle(Text("recognition.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("recognition.close") { dismiss() }.accessibilityIdentifier("recognition.close")
                }
            }
            .task(id: "\(request.recognitionId ?? "")/\(round)") { await poll() }
            // The queue sends it on reconnect while this is open.
            .onChange(of: center.requests) { _, requests in
                if let current = requests.first(where: { $0.id == request.id }) { request = current }
            }
    }

    @ViewBuilder private var content: some View {
        if !request.isSent {
            waiting
        } else if let problem {
            message(Self.text(problem), retry: false)
        } else if let recognition, recognition.status == .ready {
            if asksQuestions(recognition) {
                RecognitionQuestionsView(center: center, recognition: recognition) { answered in
                    if let answered {
                        self.recognition = answered
                        round += 1
                    } else {
                        skippedQuestions = true
                    }
                }
            } else {
                RecognitionReviewView(
                    center: center, request: request, recognition: recognition, destination: destination
                ) { dismiss() }
            }
        } else if recognition?.status == .failed {
            message("recognition.failed", retry: false)
        } else {
            VStack(spacing: 12) {
                ProgressView()
                Text("recognition.working").foregroundStyle(Palette.muted)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityIdentifier("recognition.working")
        }
    }

    private func asksQuestions(_ recognition: AiRecognition) -> Bool {
        recognition.answerable && !recognition.refined && !recognition.questions.isEmpty && !skippedQuestions
    }

    /// Not sent yet: offline (it goes once the device is online), or refused (consent, quota) until retried.
    @ViewBuilder private var waiting: some View {
        if let problem = request.problem {
            message(Self.text(problem), retry: true)
        } else {
            message("recognition.queued", retry: false)
        }
    }

    private func message(_ text: LocalizedStringKey, retry: Bool) -> some View {
        CardPage {
            FjordCard(spacing: 12) {
                Text(text).font(.subheadline).accessibilityIdentifier("recognition.message")
                if retry {
                    Button("recognition.retry") {
                        Task { if let sent = await center.retry(request.id) { request = sent } }
                    }
                    .buttonStyle(.fjordSecondary).accessibilityIdentifier("recognition.retry")
                }
                Button("recognition.discard", role: .destructive) {
                    Task {
                        await center.discard(request.id)
                        dismiss()
                    }
                }
                .buttonStyle(.fjordSecondary).accessibilityIdentifier("recognition.discard")
            }
        }
    }

    /// Reads the recognition until it is ready or failed; offline it keeps trying.
    private func poll() async {
        guard let id = request.recognitionId else { return }
        while !Task.isCancelled {
            do {
                let current = try await center.recognition(id)
                recognition = current
                if current.status == .ready || current.status == .failed { return }
            } catch .unavailable {
                // Offline for now: try again.
            } catch {
                problem = error
                return
            }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    static func text(_ problem: RecognitionProblem) -> LocalizedStringKey {
        switch problem {
        case .unavailable: "recognition.problem.unavailable"
        case .consentRequired: "recognition.problem.consent"
        case .aiConsentRequired: "recognition.problem.aiConsent"
        case .quotaExceeded: "recognition.problem.quota"
        case .notConfigured: "recognition.problem.notConfigured"
        case .notFound: "recognition.problem.notFound"
        case .expired: "recognition.problem.expired"
        }
    }
}

/// The clarifying questions: a suggested answer or a short text of one's own per question. Answering queues one
/// refinement; skipping reviews the first estimate.
struct RecognitionQuestionsView: View {
    let center: RecognitionCenter
    let recognition: AiRecognition
    /// The recognition after the answers, or nil when skipped.
    let done: (AiRecognition?) -> Void

    @State private var answers: [String: String] = [:]
    @State private var busy = false
    @State private var problem: RecognitionProblem?

    var body: some View {
        Form {
            ForEach(recognition.questions, id: \.id) { question in
                Section {
                    ForEach(question.options, id: \.self) { option in
                        Button {
                            answers[question.id] = option
                        } label: {
                            HStack {
                                Text(verbatim: option).foregroundStyle(Palette.text)
                                Spacer()
                                if answers[question.id] == option { Image(systemName: "checkmark") }
                            }
                        }
                        .accessibilityAddTraits(answers[question.id] == option ? .isSelected : [])
                        .accessibilityIdentifier("recognition.option")
                    }
                    TextField(
                        "recognition.answer",
                        text: Binding(get: { answers[question.id] ?? "" }, set: { answers[question.id] = $0 }))
                } header: {
                    Text(verbatim: question.text)
                }
                .fjordCard()
            }
            if let problem {
                Text(RecognitionFlowView.text(problem)).font(.footnote).foregroundStyle(Palette.danger)
            }
            Section {
                Button("recognition.answers.send") { Task { await send() } }
                    .disabled(busy || given.isEmpty).accessibilityIdentifier("recognition.answers.send")
                Button("recognition.answers.skip") { done(nil) }.accessibilityIdentifier("recognition.answers.skip")
            }
            .fjordCard()
        }
        .fjordList()
    }

    private var given: [AiRecognitionAnswer] {
        recognition.questions.compactMap { question in
            let answer = (answers[question.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return answer.isEmpty
                ? nil : AiRecognitionAnswer(questionId: question.id, answer: String(answer.prefix(200)))
        }
    }

    private func send() async {
        busy = true
        defer { busy = false }
        do {
            done(try await center.answer(recognition.id, given))
        } catch .notFound {
            // No longer answerable: review what there is.
            done(nil)
        } catch {
            problem = error
        }
    }
}
