import CryptoKit
import Foundation
import zlib

/// The `enduva-stream-1` payload uploaded as gzip JSON to `PUT /v1/activities/{id}/streams` (ADR-0003).
/// Absent sensors are `nil` (omitted from JSON); present sensors match `time.count` with `nil` encoded as `null`.
public struct ActivityStreamPayload: Codable, Equatable, Sendable {
    public static let formatVersion = "enduva-stream-1"
    public static let maxSamples = 100_000
    public static let maxUploadBytes = 8 * 1024 * 1024

    public let format: String
    public let time: [Double]
    public let lat: [Double?]?
    public let lng: [Double?]?
    public let altitude: [Double?]?
    public let distance: [Double?]?
    public let heartRate: [Double?]?
    public let speed: [Double?]?
    public let cadence: [Double?]?
    public let power: [Double?]?

    public init(
        time: [Double],
        lat: [Double?]? = nil,
        lng: [Double?]? = nil,
        altitude: [Double?]? = nil,
        distance: [Double?]? = nil,
        heartRate: [Double?]? = nil,
        speed: [Double?]? = nil,
        cadence: [Double?]? = nil,
        power: [Double?]? = nil
    ) {
        self.format = Self.formatVersion
        self.time = time
        self.lat = lat
        self.lng = lng
        self.altitude = altitude
        self.distance = distance
        self.heartRate = heartRate
        self.speed = speed
        self.cadence = cadence
        self.power = power
    }

    /// Channels present in this payload, matching `ActivityStreams.channels` on the API.
    public var presentChannels: Set<String> {
        var channels = Set<String>()
        if lat != nil { channels.insert("lat") }
        if lng != nil { channels.insert("lng") }
        if altitude != nil { channels.insert("altitude") }
        if distance != nil { channels.insert("distance") }
        if heartRate != nil { channels.insert("heartRate") }
        if speed != nil { channels.insert("speed") }
        if cadence != nil { channels.insert("cadence") }
        if power != nil { channels.insert("power") }
        return channels
    }

    /// Whether the stream satisfies ADR-0003 limits (format, strictly increasing time, matching column lengths,
    /// paired lat/lng, and non-decreasing cumulative distance).
    public var isValid: Bool {
        guard format == Self.formatVersion, !time.isEmpty, time.count <= Self.maxSamples else { return false }
        guard (lat == nil) == (lng == nil) else { return false }
        guard hasStrictlyIncreasingTime(), hasMatchingColumnLengths(), hasNonDecreasingDistance() else {
            return false
        }
        return true
    }

    /// Canonical sorted-key JSON bytes of this stream payload.
    public func encodedJSON() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return try encoder.encode(self)
    }

    /// Stable SHA-256 hex digest of the canonical JSON, used to detect late-arriving sample/route changes.
    public func fingerprint() throws -> String {
        let digest = SHA256.hash(data: try encodedJSON())
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    /// Gzip-compressed JSON bytes ready for `PUT /v1/activities/{id}/streams`.
    public func encodedGzip() throws -> Data {
        try Gzip.compress(try encodedJSON())
    }

    private func hasStrictlyIncreasingTime() -> Bool {
        var previous = -Double.infinity
        for sample in time {
            guard sample.isFinite, sample >= 0, sample <= 1e7, sample > previous else { return false }
            previous = sample
        }
        return true
    }

    private func hasMatchingColumnLengths() -> Bool {
        let expected = time.count
        let columns: [[Double?]?] = [lat, lng, altitude, distance, heartRate, speed, cadence, power]
        return columns.allSatisfy { column in column == nil || column?.count == expected }
    }

    private func hasNonDecreasingDistance() -> Bool {
        guard let distance else { return true }
        var previous = -Double.infinity
        for value in distance {
            guard let value else { continue }
            guard value.isFinite, value >= 0, value >= previous else { return false }
            previous = value
        }
        return true
    }
}

public enum GzipError: Error, Equatable, Sendable {
    case compressionFailed
    case decompressionFailed
}

/// RFC 1952 gzip compression and decompression using the system `zlib` library.
public enum Gzip {
    private static let chunkSize = 16_384

    public static func compress(_ input: Data) throws(GzipError) -> Data {
        var stream = z_stream()
        let initStatus = deflateInit2_(
            &stream,
            Z_DEFAULT_COMPRESSION,
            Z_DEFLATED,
            MAX_WBITS + 16,
            MAX_MEM_LEVEL,
            Z_DEFAULT_STRATEGY,
            ZLIB_VERSION,
            Int32(MemoryLayout<z_stream>.size)
        )
        guard initStatus == Z_OK else { throw .compressionFailed }
        defer { deflateEnd(&stream) }

        var output = Data()
        var buffer = [UInt8](repeating: 0, count: chunkSize)
        var status: Int32 = Z_OK

        input.withUnsafeBytes { rawBuffer in
            let base = rawBuffer.bindMemory(to: Bytef.self).baseAddress
            stream.next_in = UnsafeMutablePointer(mutating: base)
            stream.avail_in = uInt(input.count)

            repeat {
                let produced = buffer.withUnsafeMutableBytes { outRaw -> Int in
                    stream.next_out = outRaw.bindMemory(to: Bytef.self).baseAddress
                    stream.avail_out = uInt(chunkSize)
                    status = deflate(&stream, Z_FINISH)
                    return chunkSize - Int(stream.avail_out)
                }
                if produced > 0 {
                    output.append(contentsOf: buffer.prefix(produced))
                }
            } while status == Z_OK
        }

        guard status == Z_STREAM_END else { throw .compressionFailed }
        return output
    }

    public static func decompress(_ input: Data) throws(GzipError) -> Data {
        guard !input.isEmpty else { throw .decompressionFailed }
        var stream = z_stream()
        let initStatus = inflateInit2_(
            &stream,
            MAX_WBITS + 32,
            ZLIB_VERSION,
            Int32(MemoryLayout<z_stream>.size)
        )
        guard initStatus == Z_OK else { throw .decompressionFailed }
        defer { inflateEnd(&stream) }

        var output = Data()
        var buffer = [UInt8](repeating: 0, count: chunkSize)
        var status: Int32 = Z_OK

        input.withUnsafeBytes { rawBuffer in
            let base = rawBuffer.bindMemory(to: Bytef.self).baseAddress
            stream.next_in = UnsafeMutablePointer(mutating: base)
            stream.avail_in = uInt(input.count)

            repeat {
                let produced = buffer.withUnsafeMutableBytes { outRaw -> Int in
                    stream.next_out = outRaw.bindMemory(to: Bytef.self).baseAddress
                    stream.avail_out = uInt(chunkSize)
                    status = inflate(&stream, Z_NO_FLUSH)
                    return chunkSize - Int(stream.avail_out)
                }
                if produced > 0 {
                    output.append(contentsOf: buffer.prefix(produced))
                }
            } while status == Z_OK
        }

        guard status == Z_STREAM_END else { throw .decompressionFailed }
        return output
    }
}
