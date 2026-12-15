import HealthKit

/// Subtypes of the `other` sport (issue #645): every HealthKit workout type that isn't a run, ride, hike, walk, swim or
/// strength session, as a stable lowercase slug stored as the activity's `subType`. Unmapped types become `other`.
enum HealthKitOtherSport {
    /// Strength sessions carry their load as Enduva workouts (ADR-0006), so these types are never imported as
    /// activities: nothing counts twice.
    static let strengthTypes: Set<HKWorkoutActivityType> = [.traditionalStrengthTraining, .functionalStrengthTraining]

    /// The subtype of a workout of `type`. HealthKit has no padel type, so padel apps log tennis, racquetball or
    /// another type: any of `labels` (the brand and the source app name, each checked) containing "padel" wins.
    static func slug(for type: HKWorkoutActivityType, labels: [String?]) -> String {
        if labels.contains(where: { $0?.localizedCaseInsensitiveContains("padel") == true }) { return "padel" }
        return slugs[type] ?? "other"
    }

    private static let slugs: [HKWorkoutActivityType: String] = {
        let groups: [String: [HKWorkoutActivityType]] = [
            "tennis": [.tennis],
            "badminton": [.badminton],
            "squash": [.squash],
            "table_tennis": [.tableTennis],
            "pickleball": [.pickleball],
            "hiit": [.highIntensityIntervalTraining],
            "soccer": [.soccer],
            "basketball": [.basketball],
            "volleyball": [.volleyball],
            "handball": [.handball],
            "hockey": [.hockey],
            "golf": [.golf],
            "climbing": [.climbing],
            "rowing": [.rowing],
            "paddling": [.paddleSports],
            "elliptical": [.elliptical],
            "stairs": [.stairClimbing, .stairs],
            "yoga": [.yoga],
            "pilates": [.pilates, .barre],
            "dance": [.dance, .cardioDance, .socialDance, .danceInspiredTraining],
            "martial_arts": [.martialArts, .wrestling],
            "boxing": [.boxing, .kickboxing],
            "cross_training": [
                .crossTraining, .mixedCardio, .mixedMetabolicCardioTraining, .jumpRope, .stepTraining,
            ],
            "core_training": [.coreTraining],
            "mobility": [.flexibility, .preparationAndRecovery, .cooldown],
            "skiing": [.downhillSkiing, .crossCountrySkiing, .snowSports],
            "snowboarding": [.snowboarding],
            "skating": [.skatingSports],
        ]
        var slugs: [HKWorkoutActivityType: String] = [:]
        for (slug, types) in groups {
            for type in types { slugs[type] = slug }
        }
        return slugs
    }()
}
