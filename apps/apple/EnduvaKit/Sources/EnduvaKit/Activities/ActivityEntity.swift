import EnduvaAPIClient
import Foundation

public typealias ActivityData = Components.Schemas.ActivityData
public typealias ActivityLap = Components.Schemas.ActivityData.lapsPayloadPayload
public typealias ActivitySport = Components.Schemas.ActivitySport
public typealias ActivitySource = Components.Schemas.ActivitySource
public typealias ActivityLapKind = Components.Schemas.ActivityLapKind

/// The synced `activity` entity (ADR-0003, ADR-0004). Payloads are `ActivityData`; streams are uploaded separately.
public enum ActivityEntity: SyncEntity {
    public typealias Payload = ActivityData
    public static let key = "activity"
}

extension ActivityData {
    /// Merges a freshly re-imported HealthKit snapshot onto an existing activity, keeping user-editable fields
    /// (`title`, `description`, `privateNotes`, `rpe`) and falling back to existing measurements when a re-import
    /// lacks a field that was already populated.
    public func mergingReimport(onto existing: ActivityData) -> ActivityData {
        ActivityData(
            sport: sport,
            subType: subType ?? existing.subType,
            startedAt: startedAt,
            timeZone: timeZone,
            durationS: durationS,
            movingTimeS: movingTimeS ?? existing.movingTimeS,
            distanceM: distanceM ?? existing.distanceM,
            elevationGainM: elevationGainM ?? existing.elevationGainM,
            avgHeartRate: avgHeartRate ?? existing.avgHeartRate,
            maxHeartRate: maxHeartRate ?? existing.maxHeartRate,
            avgSpeedMps: avgSpeedMps ?? existing.avgSpeedMps,
            maxSpeedMps: maxSpeedMps ?? existing.maxSpeedMps,
            avgCadence: avgCadence ?? existing.avgCadence,
            energyKcal: energyKcal ?? existing.energyKcal,
            rpe: existing.rpe ?? rpe,
            title: existing.title ?? title,
            description: existing.description ?? description,
            privateNotes: existing.privateNotes ?? privateNotes,
            source: existing.source,
            externalId: existing.externalId ?? externalId,
            device: device ?? existing.device,
            laps: laps.isEmpty ? existing.laps : laps
        )
    }
}
