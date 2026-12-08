import Foundation

/// What the diary writes to Apple Health, one HealthKit quantity type each (task 3.7b).
public enum HealthNutritionKind: String, Codable, Sendable, CaseIterable {
    /// kcal.
    case energy
    /// Grams, like the next six.
    case protein
    case fat
    case saturatedFat
    case carbohydrate
    case sugar
    case fibre
    /// Grams of sodium, from the label's salt (salt = sodium × 2.5).
    case sodium
    /// Millilitres of water drunk.
    case water
    /// Kilograms of body weight.
    case bodyMass
}

/// One sample Enduva keeps in Apple Health. Its sync identifier is stable per diary row and nutrient, so HealthKit
/// replaces the sample on an edit (`HKMetadataKeySyncIdentifier` with a higher version) instead of adding another.
public struct HealthNutritionSample: Sendable, Equatable {
    public let syncIdentifier: String
    public let kind: HealthNutritionKind
    /// In the kind's unit: kcal, g, ml or kg.
    public let value: Double
    public let date: Date
    /// The food's name for `HKMetadataKeyFoodType`.
    public let foodName: String?

    public init(syncIdentifier: String, kind: HealthNutritionKind, value: Double, date: Date, foodName: String?) {
        self.syncIdentifier = syncIdentifier
        self.kind = kind
        self.value = value
        self.date = date
        self.foodName = foodName
    }

    /// Everything Health shows of the sample: a sample whose fingerprint is unchanged isn't written again.
    var fingerprint: String { "\(kind.rawValue)|\(value)|\(date.timeIntervalSince1970)|\(foodName ?? "")" }
}

/// A weight read from Apple Health.
public struct HealthWeightReading: Sendable, Equatable {
    public let uuid: UUID
    public let kg: Double
    public let date: Date
    /// `HKMetadataKeyTimeZone`, if the writer set it.
    public let timeZone: String?
    /// `HKMetadataKeySyncIdentifier`, if the writer set one.
    public let syncIdentifier: String?
    /// Saved by this app (on any of the user's devices).
    public let isOwn: Bool

    public init(uuid: UUID, kg: Double, date: Date, timeZone: String?, syncIdentifier: String?, isOwn: Bool) {
        self.uuid = uuid
        self.kg = kg
        self.date = date
        self.timeZone = timeZone
        self.syncIdentifier = syncIdentifier
        self.isOwn = isOwn
    }

    /// Enduva's own weight coming back: never imported, so a weight isn't logged twice.
    var isEnduvas: Bool { isOwn || syncIdentifier?.hasPrefix(HealthNutritionMapping.prefix) == true }
}

/// Apple Health as the nutrition sync needs it. A protocol, so tests use an in-memory Health.
public protocol HealthNutritionStoring: Sendable {
    /// Whether the user lets Enduva write this kind.
    func canWrite(_ kind: HealthNutritionKind) async -> Bool
    /// Saves the samples with `HKMetadataKeySyncVersion` `version`: each replaces an older sample with its sync
    /// identifier.
    func save(_ samples: [HealthNutritionSample], version: Int) async throws
    /// Deletes this app's samples of `kind` with these sync identifiers.
    func delete(_ kind: HealthNutritionKind, syncIdentifiers: [String]) async throws
    /// The weights measured since `date`, from every source.
    func weights(since date: Date) async throws -> [HealthWeightReading]
}

/// Which samples the diary's rows become.
public enum HealthNutritionMapping {
    static let prefix = "enduva."

    /// The time of day a meal's samples get, as the diary only knows the day.
    static func hour(of meal: DiaryMeal) -> Int {
        switch meal {
        case .breakfast: 8
        case .lunch: 12
        case .snack: 15
        case .dinner: 19
        }
    }

    static func date(_ day: String, hour: Int, timeZone: TimeZone) -> Date? {
        guard let midnight = DiaryMath.date(day) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = Calendar(identifier: .gregorian).dateComponents(in: .gmt, from: midnight)
        return calendar.date(from: DateComponents(year: parts.year, month: parts.month, day: parts.day, hour: hour))
    }

    /// An entry's nutrients that Health has a type for; unknown and zero values are left out.
    public static func samples(entry id: UUID, _ entry: DiaryEntryData, timeZone: TimeZone) -> [HealthNutritionSample] {
        guard let date = date(entry.date, hour: hour(of: entry.meal), timeZone: timeZone) else { return [] }
        let nutrients = entry.nutrients
        let values: [(HealthNutritionKind, Double?)] = [
            (.energy, nutrients.energyKcal), (.protein, nutrients.protein), (.fat, nutrients.fat),
            (.saturatedFat, nutrients.saturatedFat), (.carbohydrate, nutrients.carbohydrate),
            (.sugar, nutrients.sugar), (.fibre, nutrients.fibre), (.sodium, nutrients.salt.map { $0 / 2.5 }),
        ]
        let base = "\(prefix)\(DiaryEntryEntity.key).\(id.uuidString.lowercased())."
        return values.compactMap { kind, value in
            guard let value, value > 0 else { return nil }
            return HealthNutritionSample(
                syncIdentifier: base + kind.rawValue, kind: kind, value: value, date: date, foodName: entry.name)
        }
    }

    public static func sample(water id: UUID, _ water: WaterEntryData, timeZone: TimeZone) -> HealthNutritionSample? {
        guard water.amountMl > 0, let date = date(water.date, hour: 12, timeZone: timeZone) else { return nil }
        return HealthNutritionSample(
            syncIdentifier: "\(prefix)\(WaterEntryEntity.key).\(id.uuidString.lowercased())", kind: .water,
            value: water.amountMl, date: date, foodName: nil)
    }

    /// A weight logged in Enduva; one read from Health (`source: .healthkit`) is already there.
    public static func sample(metric id: UUID, _ metric: BodyMetricData) -> HealthNutritionSample? {
        guard metric.kind == .weight, metric.source == .manual else { return nil }
        return HealthNutritionSample(
            syncIdentifier: "\(prefix)\(BodyMetricEntity.key).\(id.uuidString.lowercased())", kind: .bodyMass,
            value: metric.value, date: metric.measuredAt, foodName: nil)
    }
}
