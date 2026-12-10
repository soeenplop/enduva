extension ActivityStreamPayload {
    /// Merges validated streams by exact timestamp, preferring populated local values where both have a sample.
    func mergingSamples(onto remote: Self) -> Self {
        let timestamps = Set(time).union(remote.time).sorted()
        let localIndices = Dictionary(uniqueKeysWithValues: time.enumerated().map { ($0.element, $0.offset) })
        let remoteIndices = Dictionary(uniqueKeysWithValues: remote.time.enumerated().map { ($0.element, $0.offset) })
        let rows = timestamps.map { (local: localIndices[$0], remote: remoteIndices[$0]) }

        func merge(_ local: [Double?]?, _ existing: [Double?]?) -> [Double?]? {
            guard local != nil || existing != nil else { return nil }
            return rows.map { row in
                row.local.flatMap { local?[$0] } ?? row.remote.flatMap { existing?[$0] }
            }
        }

        let localDistance = merge(distance, nil)
        let remoteDistance = merge(nil, remote.distance)
        return Self(
            time: timestamps,
            lat: merge(lat, remote.lat),
            lng: merge(lng, remote.lng),
            altitude: merge(altitude, remote.altitude),
            distance: Self.mergeCumulativeDistance(local: localDistance, remote: remoteDistance),
            heartRate: merge(heartRate, remote.heartRate),
            speed: merge(speed, remote.speed),
            cadence: merge(cadence, remote.cadence),
            power: merge(power, remote.power)
        )
    }

    private static func mergeCumulativeDistance(local: [Double?]?, remote: [Double?]?) -> [Double?]? {
        guard var merged = local else { return remote }
        guard let remote else { return merged }

        // Retained remote distances are fixed points. Bound local samples between them so the cumulative column
        // stays monotonic even when the devices calculated different running totals from partial samples.
        var upperBound = Double.infinity
        for index in merged.indices.reversed() {
            if let value = merged[index] {
                merged[index] = min(value, upperBound)
            } else if let value = remote[index] {
                merged[index] = value
                upperBound = value
            }
        }
        var lowerBound = 0.0
        for index in merged.indices {
            guard let value = merged[index] else { continue }
            lowerBound = max(lowerBound, value)
            merged[index] = lowerBound
        }
        return merged
    }
}
