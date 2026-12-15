import EnduvaAPIClient
import Foundation

public typealias DiaryEntryData = Components.Schemas.DiaryEntryData
/// How an entry's food was found: by hand, a barcode scan or AI recognition.
public typealias DiaryEntrySource = Components.Schemas.DiaryEntryData.sourcePayload
public typealias WaterEntryData = Components.Schemas.WaterEntryData
public typealias CustomFoodData = Components.Schemas.CustomFoodData
public typealias CustomFoodServing = Components.Schemas.CustomFoodData.servingsPayloadPayload
public typealias FavouriteFoodData = Components.Schemas.FavouriteFoodData
public typealias RecipeData = Components.Schemas.RecipeData
public typealias DishData = Components.Schemas.DishData
public typealias DishIngredient = Components.Schemas.DishIngredient
public typealias DiaryFoodSource = Components.Schemas.DiaryFoodSource
public typealias DiaryNutrients = Components.Schemas.DiaryNutrients
public typealias DiaryMeal = Components.Schemas.DiaryMeal
public typealias ServingUnit = Components.Schemas.ServingUnit
public typealias AmountUnit = Components.Schemas.AmountUnit
public typealias BodyMetricData = Components.Schemas.BodyMetricData
public typealias BodyMetricSource = Components.Schemas.BodyMetricSource
public typealias FoodSummary = Components.Schemas.FoodSummary
public typealias CatalogFood = Components.Schemas.Food
public typealias NutritionTargets = Components.Schemas.NutritionTargets
public typealias NutritionTargetInput = Components.Schemas.NutritionTargetInput
public typealias DailyNutritionTarget = Components.Schemas.DailyNutritionTarget
public typealias MeasuredActiveEnergy = Components.Schemas.MeasuredActiveEnergy
public typealias NutritionTargetBreakdown = Components.Schemas.NutritionTargetBreakdown

// The synced nutrition entities (task 3.3, ADR-0004). Diary entries, water and body metrics are health data: the
// server refuses their writes without the `health_data` consent and hides their rows from pull and snapshot. Custom
// foods, favourites and recipes are not; a dish (a cooked batch, task 3.9) is.

/// One logged food or quick-add, with the nutrient snapshot the client computed. Health data.
public enum DiaryEntryEntity: SyncEntity {
    public typealias Payload = DiaryEntryData
    public static let key = "diary_entry"
}

/// Water drunk on a day. Health data.
public enum WaterEntryEntity: SyncEntity {
    public typealias Payload = WaterEntryData
    public static let key = "water_entry"
}

/// A food the user entered, per 100 g or ml. Not health data.
public enum CustomFoodEntity: SyncEntity {
    public typealias Payload = CustomFoodData
    public static let key = "custom_food"
}

/// A food marked as favourite; one live favourite per food. Not health data.
public enum FavouriteFoodEntity: SyncEntity {
    public typealias Payload = FavouriteFoodData
    public static let key = "favourite_food"
}

/// A weight, body fat or circumference (task 3.3b). Health data.
public enum BodyMetricEntity: SyncEntity {
    public typealias Payload = BodyMetricData
    public static let key = "body_metric"
}

/// A reusable recipe: ingredients with their snapshots, and what it yields (task 3.9). Not health data.
public enum RecipeEntity: SyncEntity {
    public typealias Payload = RecipeData
    public static let key = "recipe"
}

/// A cooked batch with its ingredient snapshot; diary entries eat shares of it (task 3.9). Health data.
public enum DishEntity: SyncEntity {
    public typealias Payload = DishData
    public static let key = "dish"
}
