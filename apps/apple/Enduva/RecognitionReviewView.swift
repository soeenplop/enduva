import EnduvaKit
import SwiftUI

/// The recognised items to confirm: per item one of its top-3 catalog matches or the AI estimate, the amount, and
/// whether to keep it. Confirming logs the kept items to the chosen meal.
struct RecognitionReviewView: View {
    let center: RecognitionCenter
    let request: RecognitionRequest
    let recognition: AiRecognition
    let done: () -> Void

    @State private var choices: [String: RecognitionChoice]
    @State private var meal: DiaryMeal
    @State private var busy = false
    @State private var failed = false

    init(center: RecognitionCenter, request: RecognitionRequest, recognition: AiRecognition, done: @escaping () -> Void)
    {
        self.center = center
        self.request = request
        self.recognition = recognition
        self.done = done
        _choices = State(
            initialValue: Dictionary(
                uniqueKeysWithValues: recognition.items.map { ($0.id, RecognitionDraft.defaultChoice($0)) }))
        _meal = State(initialValue: request.meal)
    }

    var body: some View {
        Form {
            if recognition.items.isEmpty {
                Text("recognition.empty").foregroundStyle(Palette.muted).accessibilityIdentifier("recognition.empty")
            }
            ForEach(Array(recognition.items.enumerated()), id: \.element.id) { index, item in
                itemSection(item, index: index)
            }
            Section {
                Picker("nutrition.meal", selection: $meal) {
                    ForEach(NutritionFormat.meals, id: \.self) { Text(NutritionFormat.meal($0)).tag($0) }
                }
                LabeledContent("recognition.total") {
                    Text("nutrition.kcal \(NutritionFormat.kcal(totalKcal))")
                        .accessibilityIdentifier("recognition.total")
                }
            } footer: {
                Text("recognition.review.footer")
            }
            .fjordCard()
            if failed { LimitsHint() }
            Section {
                Button("recognition.confirm") { Task { await confirm() } }
                    .disabled(busy || !canConfirm).accessibilityIdentifier("recognition.confirm")
            }
            .fjordCard()
        }
        .fjordList()
    }

    private func itemSection(_ item: AiRecognitionItem, index: Int) -> some View {
        let choice = binding(item)
        let matches = RecognitionDraft.catalogMatches(item)
        return Section {
            Toggle("recognition.item.keep", isOn: choice.included)
                .accessibilityIdentifier("recognition.item.\(index).keep")
            if choice.wrappedValue.included {
                Picker("recognition.item.food", selection: choice.pick) {
                    ForEach(Array(matches.enumerated()), id: \.offset) { offset, match in
                        Text(verbatim: Self.label(match)).tag(RecognitionChoice.Pick.match(offset))
                    }
                    Text("recognition.item.estimate").tag(RecognitionChoice.Pick.estimate)
                }
                .pickerStyle(.inline)
                .accessibilityIdentifier("recognition.item.\(index).food")
                NumberField(
                    title: "recognition.item.amount",
                    value: Binding(get: { choice.wrappedValue.grams }, set: { choice.wrappedValue.grams = $0 ?? 0 }),
                    unit: unit(item, choice.wrappedValue), identifier: "recognition.item.\(index).amount")
                LabeledContent("recognition.item.energy") {
                    Text("nutrition.kcal \(NutritionFormat.kcal(RecognitionDraft.kcal(item, choice.wrappedValue)))")
                        .accessibilityIdentifier("recognition.item.\(index).kcal")
                }
            }
        } header: {
            Text(verbatim: item.name)
        }
        .fjordCard()
    }

    private func binding(_ item: AiRecognitionItem) -> Binding<RecognitionChoice> {
        Binding(
            get: { choices[item.id] ?? RecognitionDraft.defaultChoice(item) },
            set: { choices[item.id] = $0 })
    }

    private func unit(_ item: AiRecognitionItem, _ choice: RecognitionChoice) -> String {
        RecognitionDraft.match(item, choice)?.basis == .ml ? "ml" : "g"
    }

    static func label(_ match: AiRecognitionMatch) -> String {
        let name = match.brand.map { "\(match.name) · \($0)" } ?? match.name
        guard let kcal = match.energyKcal else { return name }
        return "\(name) · \(NutritionFormat.kcal(kcal)) kcal / 100 \(match.basis == .ml ? "ml" : "g")"
    }

    private var kept: [(AiRecognitionItem, RecognitionChoice)] {
        recognition.items.compactMap { item in
            choices[item.id].flatMap { $0.included ? (item, $0) : nil }
        }
    }

    private var canConfirm: Bool {
        !kept.isEmpty && kept.allSatisfy { DiaryLimits.isAmount($0.1.grams) }
    }

    private var totalKcal: Double {
        kept.reduce(0) { $0 + (RecognitionDraft.kcal($1.0, $1.1) ?? 0) }
    }

    private func confirm() async {
        busy = true
        defer { busy = false }
        if await center.confirm(request, recognition, choices: choices, meal: meal) {
            done()
        } else {
            failed = true
        }
    }
}

/// The diary's list of recognitions not confirmed yet: waiting for a connection, refused, or ready to review.
struct RecognitionQueueCard: View {
    let center: RecognitionCenter
    let open: (RecognitionRequest) -> Void

    var body: some View {
        if !center.requests.isEmpty {
            FjordCard(spacing: 8) {
                CardTitle(text: "recognition.queue.title")
                ForEach(center.requests) { request in
                    Button {
                        open(request)
                    } label: {
                        row(request)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("recognition.queue.row")
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("recognition.queue")
        }
    }

    private func row(_ request: RecognitionRequest) -> some View {
        HStack {
            Image(systemName: request.hasPhoto ? "camera" : "text.bubble").foregroundStyle(Palette.muted)
            VStack(alignment: .leading, spacing: 2) {
                if let text = request.text {
                    Text(verbatim: text).lineLimit(1).foregroundStyle(Palette.text)
                } else {
                    Text("recognition.queue.photo").foregroundStyle(Palette.text)
                }
                Text(Self.status(request)).font(.caption).foregroundStyle(Palette.muted)
                    .accessibilityIdentifier("recognition.queue.status")
            }
            Spacer()
            Image(systemName: "chevron.right").font(.caption).foregroundStyle(Palette.muted)
        }
        .frame(minHeight: 44)
        .contentShape(.rect)
    }

    static func status(_ request: RecognitionRequest) -> LocalizedStringKey {
        if request.isSent { return "recognition.queue.sent" }
        return request.problem == nil ? "recognition.queue.waiting" : "recognition.queue.problem"
    }
}
