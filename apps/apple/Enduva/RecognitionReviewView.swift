import EnduvaKit
import SwiftUI

/// The recognised items to confirm: per item one of its top-3 catalog matches or the AI estimate, the amount, and
/// whether to keep it. A recognised dish (#612) shows its ingredients under it, with the share eaten and whether to
/// keep it as a recipe. Confirming logs the kept items, and each dish with the share eaten, to the chosen meal. For the
/// ingredients of a recipe or dish (#649) every item is listed on its own, a dish's too, and the kept ones are added.
struct RecognitionReviewView: View {
    let center: RecognitionCenter
    let request: RecognitionRequest
    let recognition: AiRecognition
    let destination: RecognitionDestination
    let done: () -> Void

    @State private var choices: [String: RecognitionChoice]
    @State private var dishChoices: [String: RecognitionDishChoice]
    @State private var meal: DiaryMeal
    @State private var busy = false
    @State private var failed = false

    init(
        center: RecognitionCenter, request: RecognitionRequest, recognition: AiRecognition,
        destination: RecognitionDestination = .diary, done: @escaping () -> Void
    ) {
        self.center = center
        self.request = request
        self.recognition = recognition
        self.destination = destination
        self.done = done
        _choices = State(
            initialValue: Dictionary(
                recognition.items.map { ($0.id, RecognitionDraft.defaultChoice($0)) },
                uniquingKeysWith: { first, _ in first }))
        _dishChoices = State(
            initialValue: Dictionary(
                (recognition.dishes ?? []).map { ($0.id, RecognitionDraft.defaultChoice($0)) },
                uniquingKeysWith: { first, _ in first }))
        _meal = State(initialValue: request.meal)
    }

    var body: some View {
        Form {
            if recognition.items.isEmpty {
                Text("recognition.empty").foregroundStyle(Palette.muted).accessibilityIdentifier("recognition.empty")
            }
            if destination.isDiary {
                ForEach(Array(groups.dishes.enumerated()), id: \.element.dish.id) { dishIndex, group in
                    dishSection(group.dish, index: dishIndex)
                    ForEach(group.items, id: \.id) { item in itemSection(item, index: index(of: item)) }
                }
                ForEach(groups.loose, id: \.id) { item in itemSection(item, index: index(of: item)) }
            } else {
                ForEach(recognition.items, id: \.id) { item in itemSection(item, index: index(of: item)) }
            }
            Section {
                if destination.isDiary {
                    Picker("nutrition.meal", selection: $meal) {
                        ForEach(NutritionFormat.meals, id: \.self) { Text(NutritionFormat.meal($0)).tag($0) }
                    }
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
            if let room = tooMany {
                Text("recognition.ingredients.tooMany \(room)").font(.footnote).foregroundStyle(Palette.danger)
                    .accessibilityIdentifier("recognition.ingredients.tooMany")
            }
            Section {
                Button(confirmTitle) { Task { await confirm() } }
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

    private var groups:
        (
            dishes: [(dish: AiRecognitionDish, items: [AiRecognitionItem])], loose: [AiRecognitionItem]
        )
    { RecognitionDraft.groups(recognition) }

    /// The item's place in the recognition, for its accessibility identifiers.
    private func index(of item: AiRecognitionItem) -> Int {
        recognition.items.firstIndex { $0.id == item.id } ?? 0
    }

    private func dishSection(_ dish: AiRecognitionDish, index: Int) -> some View {
        let choice = Binding(
            get: { dishChoices[dish.id] ?? RecognitionDraft.defaultChoice(dish) },
            set: { dishChoices[dish.id] = $0 })
        return Section {
            NumberField(
                title: "recognition.dish.share",
                value: Binding(
                    get: { choice.wrappedValue.share * 100 }, set: { choice.wrappedValue.share = ($0 ?? 0) / 100 }),
                unit: "%", identifier: "recognition.dish.\(index).share")
            Toggle("recognition.dish.recipe", isOn: choice.recipe)
                .accessibilityIdentifier("recognition.dish.\(index).recipe")
        } header: {
            Text(verbatim: dish.name).accessibilityIdentifier("recognition.dish.\(index)")
        } footer: {
            Text("recognition.dish.footer")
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

    private func kept(_ items: [AiRecognitionItem]) -> [(AiRecognitionItem, RecognitionChoice)] {
        items.compactMap { item in choices[item.id].flatMap { $0.included ? (item, $0) : nil } }
    }

    private func kcal(_ items: [AiRecognitionItem]) -> Double {
        kept(items).reduce(0) { $0 + (RecognitionDraft.kcal($1.0, $1.1) ?? 0) }
    }

    private func dishChoice(_ dish: AiRecognitionDish) -> RecognitionDishChoice {
        dishChoices[dish.id] ?? RecognitionDraft.defaultChoice(dish)
    }

    /// The room left in the recipe or dish when more items are kept than fit (50 ingredients at most), else nil.
    private var tooMany: Int? {
        guard case .ingredients(let room, _) = destination,
            RecognitionDraft.kept(recognition, choices: choices).count > room
        else { return nil }
        return room
    }

    private var confirmTitle: LocalizedStringKey {
        destination.isDiary ? "recognition.confirm" : "recognition.ingredients.confirm"
    }

    private var canConfirm: Bool {
        if case .ingredients(let room, _) = destination {
            let kept = RecognitionDraft.kept(recognition, choices: choices)
            return !kept.isEmpty && kept.count <= room && kept.allSatisfy { DiaryLimits.isAmount($0.choice.grams) }
        }
        let groups = groups
        let keptDishes = groups.dishes.filter { !kept($0.items).isEmpty }
        let keptItems = kept(groups.loose) + keptDishes.flatMap { kept($0.items) }
        return !keptItems.isEmpty && keptItems.allSatisfy { DiaryLimits.isAmount($0.1.grams) }
            && keptDishes.allSatisfy { dishChoice($0.dish).isValid }
    }

    /// The loose items, and each dish times the share eaten.
    private var totalKcal: Double {
        if !destination.isDiary { return kcal(recognition.items) }
        let groups = groups
        return kcal(groups.loose) + groups.dishes.reduce(0) { $0 + kcal($1.items) * dishChoice($1.dish).share }
    }

    private func confirm() async {
        busy = true
        defer { busy = false }
        if case .ingredients(_, let add) = destination {
            guard let ingredients = await center.ingredients(recognition, choices: choices) else {
                failed = true
                return
            }
            add(ingredients)
            done()
            return
        }
        if await center.confirm(request, recognition, choices: choices, dishChoices: dishChoices, meal: meal) {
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
