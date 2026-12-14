import EnduvaKit
import SwiftUI

/// A change the coach made: what it did, the object as the change left it (a meal with its entries, a recipe with its
/// ingredients, a dish with its portions, a workout or routine with its sets, a plan or its changed sessions by day, an
/// activity), the way to the object and the undo. A new card kind only adds a case to
/// `CoachCard.Content` and its overview here (ADR-0011).
struct CoachChangeCard: View {
    let card: CoachCard
    let undoing: Bool
    let undo: () async -> Void
    let open: () -> Void

    var body: some View {
        FjordCard(spacing: 12) {
            header
            overview
            footer
        }
        .opacity(card.undoneAt == nil ? 1 : 0.6)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("coach.card")
    }

    private var header: some View {
        HStack(spacing: 12) {
            IconTile(systemName: icon)
            VStack(alignment: .leading, spacing: 2) {
                Eyebrow(text: action)
                title.font(.manrope(16, relativeTo: .headline)).foregroundStyle(Palette.text)
            }
            Spacer()
            if card.undoneAt != nil {
                Text("coach.card.undone").font(.caption.weight(.semibold)).foregroundStyle(Palette.muted)
                    .padding(.horizontal, 8).padding(.vertical, 4)
                    .background(Palette.surfaceMuted, in: .capsule)
                    .accessibilityIdentifier("coach.card.undone")
            }
        }
    }

    private var icon: String {
        switch card.content {
        case .meal: "fork.knife"
        case .recipe: "book"
        case .dish: "frying.pan"
        case .workout: "dumbbell"
        case .routine: "list.bullet.clipboard"
        case .plan, .sessions: "calendar"
        case .activity(let activity): PlanFormat.icon(.endurance(activity.sport))
        }
    }

    private var action: LocalizedStringKey {
        switch card.action {
        case .created: "coach.card.created"
        case .updated: "coach.card.updated"
        case .deleted: "coach.card.deleted"
        }
    }

    @ViewBuilder private var title: some View {
        switch card.content {
        case .meal(let meal):
            HStack(spacing: 4) {
                CoachMealName(meal: meal.meal)
                Text(verbatim: "· \(NutritionFormat.day(meal.date))")
            }
        case .recipe(let recipe): Text(verbatim: recipe.name)
        case .dish(let dish): Text(verbatim: dish.name)
        case .workout(let workout): Text(verbatim: "\(workout.title) · \(NutritionFormat.day(workout.date))")
        case .routine(let routine): Text(verbatim: routine.name)
        case .plan(let plan): Text(verbatim: plan.name)
        case .sessions(let sessions): Text(verbatim: sessions.planName)
        case .activity(let activity):
            HStack(spacing: 4) {
                if let title = activity.title { Text(verbatim: title) } else { activity.sport?.label }
                Text(verbatim: "· \(NutritionFormat.day(activity.date))")
            }
        }
    }

    @ViewBuilder private var overview: some View {
        switch card.content {
        case .meal(let meal): CoachMealOverview(meal: meal)
        case .recipe(let recipe):
            CoachIngredients(ingredients: recipe.ingredients)
            CoachMacrosLine(macros: recipe.nutrients)
        case .dish(let dish): CoachDishOverview(dish: dish)
        case .workout(let workout): CoachWorkoutOverview(workout: workout)
        case .routine(let routine): CoachExercises(exercises: routine.exercises)
        case .plan(let plan): CoachPlanOverview(plan: plan)
        case .sessions(let sessions): CoachSessionRows(sessions: sessions.sessions)
        case .activity(let activity): CoachActivityOverview(activity: activity)
        }
    }

    private var footer: some View {
        HStack(spacing: 16) {
            if canOpen {
                Button(openTitle, action: open)
                    .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
                    .accessibilityIdentifier("coach.card.open")
            }
            Spacer()
            if card.undoneAt == nil {
                if undoing {
                    ProgressView()
                } else {
                    Button("coach.card.undo", systemImage: "arrow.uturn.backward") { Task { await undo() } }
                        .font(.subheadline.weight(.semibold)).frame(minHeight: 44)
                        .accessibilityIdentifier("coach.card.undo")
                }
            }
        }
    }

    /// A meal opens its diary day and sessions their week, which are always there; the calendar only shows an active plan.
    private var canOpen: Bool {
        switch card.content {
        case .meal, .sessions: true
        case .plan(let plan): !card.isGone && plan.status == "active"
        default: !card.isGone
        }
    }

    private var openTitle: LocalizedStringKey {
        switch card.content {
        case .meal: "coach.card.meal.open"
        case .recipe: "coach.card.recipe.open"
        case .dish: "coach.card.dish.open"
        case .workout: "coach.card.workout.open"
        case .routine: "coach.card.routine.open"
        case .plan, .sessions: "coach.card.plan.open"
        case .activity: "coach.card.activity.open"
        }
    }
}

/// A meal's name from its API value; an unknown one as it is.
struct CoachMealName: View {
    let meal: String

    var body: some View {
        if let known = DiaryMeal(rawValue: meal) {
            Text(NutritionFormat.meal(known))
        } else {
            Text(verbatim: meal)
        }
    }
}

/// A meal's entries after the change (changed ones in bold, removed ones struck through) and its totals.
struct CoachMealOverview: View {
    let meal: CoachMealCard

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(meal.items) { item in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if let name = item.name {
                        Text(verbatim: name)
                    } else {
                        Text("coach.card.unnamed")
                    }
                    Spacer()
                    CoachPortion(item: item).foregroundStyle(Palette.muted)
                    Text("nutrition.kcal \(NutritionFormat.kcal(item.energyKcal))")
                        .monospacedDigit()
                }
                .font(.subheadline.weight(item.changed ? .semibold : .regular))
                .strikethrough(item.removed)
                .foregroundStyle(item.removed ? Palette.muted : Palette.text)
            }
            Divider()
            CoachMacrosLine(macros: meal.totals)
        }
    }
}

/// An entry's amount, or its servings.
struct CoachPortion: View {
    let item: CoachMealCard.Item

    var body: some View {
        if let amount = item.amount {
            Text(verbatim: "\(NutritionFormat.amount(amount)) \(item.amountUnit ?? "g")")
        } else if let count = item.servingCount {
            HStack(spacing: 4) {
                Text(verbatim: NutritionFormat.amount(count))
                if let unit = item.servingUnit.flatMap(ServingUnit.init(rawValue:)) {
                    Text(NutritionFormat.serving(unit))
                }
            }
        }
    }
}

/// Up to six ingredients and how many more there are.
struct CoachIngredients: View {
    let ingredients: [CoachIngredient]

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(ingredients.prefix(6).enumerated()), id: \.offset) { _, ingredient in
                HStack {
                    Text(verbatim: ingredient.name)
                    Spacer()
                    Text(verbatim: "\(NutritionFormat.amount(ingredient.amount)) \(ingredient.amountUnit)")
                        .foregroundStyle(Palette.muted)
                }
                .font(.subheadline)
            }
            if ingredients.count > 6 {
                Text("coach.card.moreIngredients \(ingredients.count - 6)")
                    .font(.footnote).foregroundStyle(Palette.muted)
            }
        }
    }
}

/// A dish's remainder, its portions eaten and its batch totals.
struct CoachDishOverview: View {
    let dish: CoachDishCard

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if dish.finished {
                Text("coach.card.dish.finished").font(.subheadline).foregroundStyle(Palette.muted)
            } else {
                let remaining = dish.remainingFraction.formatted(.percent.precision(.fractionLength(0)))
                Text("coach.card.dish.remaining \(remaining)").font(.subheadline).foregroundStyle(Palette.muted)
            }
            ForEach(dish.portions) { portion in
                HStack(spacing: 4) {
                    Text(verbatim: NutritionFormat.day(portion.date))
                    Text(verbatim: "·")
                    CoachMealName(meal: portion.meal)
                    Spacer()
                    Text(verbatim: portion.fraction.formatted(.percent.precision(.fractionLength(0))))
                        .foregroundStyle(Palette.muted)
                    Text("nutrition.kcal \(NutritionFormat.kcal(portion.energyKcal))").monospacedDigit()
                }
                .font(.subheadline)
            }
            CoachMacrosLine(macros: dish.nutrients)
        }
    }
}

/// Energy and macros in one quiet line.
struct CoachMacrosLine: View {
    let macros: CoachMacros

    var body: some View {
        Text(
            "coach.card.macros \(NutritionFormat.kcal(macros.energyKcal)) \(NutritionFormat.amount(macros.protein)) \(NutritionFormat.amount(macros.carbohydrate)) \(NutritionFormat.amount(macros.fat))"
        )
        .font(.footnote).foregroundStyle(Palette.muted).monospacedDigit()
    }
}
