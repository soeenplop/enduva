import EnduvaKit
import SwiftUI

/// The coach chat (#86): the thread with the coach's replies and a card per change it made, each with an undo and a
/// way to the object (a meal opens its diary day, a recipe or dish opens in a sheet, a workout, the routines, the plan
/// calendar or an activity are pushed), the input bar and deleting the history. Hints with the way to the consents when a consent is missing, and
/// the quota notice. Pushed from the diary; `nutrition`, `strength` and `training` are what the links open and what is synced
/// after a change.
struct CoachChatView: View {
    /// A recipe or dish to open in a sheet.
    enum Opened: Identifiable {
        case recipe(UUID)
        case dish(UUID)

        var id: UUID {
            switch self {
            case .recipe(let id), .dish(let id): id
            }
        }
    }

    /// A workout, the routines, the plan calendar on a day's week or an activity, pushed.
    enum Pushed: Hashable {
        case workout(UUID)
        case routines
        case calendar(day: String?)
        case activity(UUID)
    }

    @State private var model: CoachChatModel
    let nutrition: NutritionModel?
    let strength: WorkoutModel?
    /// The plan calendar and the activities.
    let training: CoachTrainingLinks?
    /// The AI analysis requests for a workout's detail.
    let workoutAnalysis: ActivityAnalysisCard.Requests?
    let consents: ConsentsModel?

    @State private var text = ""
    @State private var opened: Opened?
    @State private var pushed: Pushed?
    @State private var confirmingDelete = false
    @FocusState private var typing: Bool
    @Environment(\.dismiss) private var dismiss

    init(
        model: CoachChatModel, nutrition: NutritionModel?, strength: WorkoutModel? = nil,
        training: CoachTrainingLinks? = nil,
        workoutAnalysis: ActivityAnalysisCard.Requests? = nil, consents: ConsentsModel?
    ) {
        _model = State(initialValue: model)
        self.nutrition = nutrition
        self.strength = strength
        self.training = training
        self.workoutAnalysis = workoutAnalysis
        self.consents = consents
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) { content }.padding(16)
        }
        .defaultScrollAnchor(.bottom)
        .scrollDismissesKeyboard(.interactively)
        .background(Palette.background)
        .safeAreaInset(edge: .bottom) { if model.state == .loaded { inputBar } }
        .navigationTitle(Text("coach.title"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if model.canDeleteHistory {
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Button("coach.delete", systemImage: "trash", role: .destructive) { confirmingDelete = true }
                    } label: {
                        Label("coach.more", systemImage: "ellipsis")
                    }
                    .accessibilityIdentifier("coach.more")
                }
            }
        }
        .confirmationDialog("coach.delete.title", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("coach.delete.confirm", role: .destructive) { Task { await model.deleteHistory() } }
        } message: {
            Text("coach.delete.message")
        }
        .sheet(item: $opened) { opened in
            if let nutrition {
                NavigationStack { destination(opened, nutrition: nutrition) }.fjordDefaults()
            }
        }
        .navigationDestination(item: $pushed) { pushed in
            switch pushed {
            case .workout(let id):
                if let strength { CoachWorkoutLink(model: strength, workoutId: id, analysis: workoutAnalysis) }
            case .routines:
                if let strength { StrengthView(model: strength, analysis: workoutAnalysis) }
            case .calendar(let day): training?.calendar(day)
            case .activity(let id):
                if let training { CoachActivityLink(links: training, activityId: id) }
            }
        }
        .refreshable { await model.load() }
        .task { await model.load() }
        // A consent given or withdrawn, e.g. through the hint's link and back: the chat's state follows.
        .onChange(of: consentState) { _, _ in Task { await model.load() } }
    }

    /// The consents the chat depends on, as the consent screen leaves them.
    private var consentState: [Bool] {
        [ConsentPurpose.health_data, .ai_coach, .ai_nutrition].map { consents?.isGranted($0) ?? false }
    }

    @ViewBuilder private var content: some View {
        switch model.state {
        case .loading:
            FjordCard { ProgressView().frame(maxWidth: .infinity) }
        case .failed:
            FjordCard(spacing: 8) {
                AnalysisHint(text: "coach.loadFailed")
                AnalysisAction(title: "analysis.retry") { await model.load() }
            }
        case .healthConsentRequired:
            FjordCard(spacing: 8) {
                AnalysisHint(text: "coach.healthConsentRequired")
                consentLink
            }
            // The history can't be read without the consent, but it can still be deleted (the toolbar's menu).
            if model.cleared {
                AnalysisHint(text: "coach.deleted")
            } else if model.notice == .requestFailed {
                AnalysisHint(text: "coach.requestFailed")
            }
        case .loaded:
            hints
            if model.messages.isEmpty && model.pending == nil && model.availability == .available {
                AnalysisHint(text: "coach.empty")
            }
            ForEach(model.messages) { message in
                CoachMessageView(
                    message: message, undoing: model.undoing, undo: { id in await model.undo(id) }, open: open)
            }
            if let pending = model.pending {
                CoachBubble(text: pending, role: .user).opacity(0.6)
                HStack(spacing: 8) {
                    ProgressView()
                    Text("coach.thinking").font(.subheadline).foregroundStyle(Palette.muted)
                }
                .accessibilityIdentifier("coach.thinking")
            }
            switch model.notice {
            case .quotaExceeded: AnalysisHint(text: "coach.quotaExceeded")
            case .requestFailed: AnalysisHint(text: "coach.requestFailed")
            case .changeConflict: AnalysisHint(text: "coach.undo.conflict")
            case nil: EmptyView()
            }
        }
    }

    /// Why the coach can't answer, or can't use the diary.
    @ViewBuilder private var hints: some View {
        switch model.availability {
        case .available:
            if !model.nutrition {
                FjordCard(spacing: 8) {
                    AnalysisHint(text: "coach.nutritionConsent")
                    consentLink
                }
            }
        case .notConfigured:
            FjordCard { AnalysisHint(text: "coach.notConfigured") }
        case .consentRequired:
            FjordCard(spacing: 8) {
                AnalysisHint(text: "coach.consentRequired")
                consentLink
            }
        }
    }

    private var inputBar: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField("coach.placeholder", text: $text, axis: .vertical)
                .lineLimit(1...5)
                .textFieldStyle(.fjord)
                .focused($typing)
                .disabled(model.availability != .available)
                .onChange(of: text) { _, new in
                    if new.count > Self.maxLength { text = String(new.prefix(Self.maxLength)) }
                }
                .accessibilityIdentifier("coach.input")
            Button {
                Task { await send() }
            } label: {
                Image(systemName: "arrow.up").font(.body.weight(.semibold)).frame(width: 44, height: 44)
                    .foregroundStyle(Palette.onPrimary)
                    .background(Palette.primary, in: .circle)
            }
            .disabled(!model.canSend || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .accessibilityLabel(Text("coach.send"))
            .accessibilityIdentifier("coach.send")
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(Palette.surface)
        .overlay(alignment: .top) { Divider() }
    }

    /// The longest message the server takes.
    static let maxLength = 2000

    private func send() async {
        let sending = text
        text = ""
        if !(await model.send(sending)) && text.isEmpty { text = sending }
    }

    @ViewBuilder private var consentLink: some View {
        if let consents {
            NavigationLink("analysis.consentLink") { ConsentsView(model: consents) }
                .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
                .accessibilityIdentifier("coach.consentLink")
        }
    }

    /// A meal goes back to the diary on its day; a recipe or dish opens in a sheet, a workout is pushed. A routine
    /// has no page of its own on iPhone: its list is, where it can be started.
    private func open(_ content: CoachCard.Content) {
        switch content {
        case .meal(let meal):
            guard let nutrition else { return }
            Task { await nutrition.show(meal.date) }
            dismiss()
        case .recipe(let recipe): opened = .recipe(recipe.recipeId)
        case .dish(let dish): opened = .dish(dish.dishId)
        case .workout(let workout): pushed = .workout(workout.workoutId)
        case .routine: pushed = .routines
        case .plan(let plan):
            // A plan that runs already opens on this week.
            let today = PlanDays.localDay(.now, calendar: .current)
            pushed = .calendar(day: plan.startDate > today ? plan.startDate : nil)
        case .sessions(let sessions): pushed = .calendar(day: sessions.firstDay)
        case .activity(let activity): pushed = .activity(activity.activityId)
        }
    }

    @ViewBuilder private func destination(_ opened: Opened, nutrition: NutritionModel) -> some View {
        let meal = RecognitionSheet.defaultMeal()
        switch opened {
        case .recipe(let id):
            RecipeDetailView(model: nutrition, recipeId: id, meal: meal, done: { self.opened = nil })
        case .dish(let id):
            DishView(model: nutrition, dishId: id, meal: meal, done: { self.opened = nil })
        }
    }
}

/// One message: the text in a bubble and, for the coach, a card per change.
struct CoachMessageView: View {
    let message: CoachMessage
    let undoing: Set<UUID>
    let undo: (UUID) async -> Void
    let open: (CoachCard.Content) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !message.text.isEmpty { CoachBubble(text: message.text, role: message.role) }
            ForEach(message.cards) { card in
                CoachChangeCard(
                    card: card, undoing: undoing.contains(card.id), undo: { await undo(card.id) },
                    open: { open(card.content) })
            }
        }
        .accessibilityIdentifier(message.role == .user ? "coach.message.user" : "coach.message.assistant")
    }
}

/// A chat bubble: the user's on the right in the primary colour, the coach's on the left on the card surface.
struct CoachBubble: View {
    let text: String
    let role: CoachMessage.Role

    var body: some View {
        let user = role == .user
        Text(verbatim: text)
            .font(.body)
            .foregroundStyle(user ? Palette.onPrimary : Palette.text)
            .textSelection(.enabled)
            .padding(.horizontal, 14).padding(.vertical, 10)
            .background(user ? Palette.primary : Palette.surface, in: .rect(cornerRadius: 16))
            .overlay {
                if !user { RoundedRectangle(cornerRadius: 16).strokeBorder(Palette.border) }
            }
            .frame(maxWidth: .infinity, alignment: user ? .trailing : .leading)
            .padding(user ? .leading : .trailing, 40)
    }
}
