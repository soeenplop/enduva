import { encodePolyline, redactRoute } from '@enduva/domain';
import { describe, expect, it } from 'vitest';
import {
  buildRouteSegmentsGeoJson,
  decodeRouteSegments,
  multiSegmentBounds,
  projectRouteSegmentsSvg,
} from '../src/activities/map';

describe('redacted multi-segment route map helpers', () => {
  it('builds disjoint GeoJSON LineString features and computes bounds strictly from surviving segments', () => {
    // Route starts inside a home privacy zone (52.52, 13.30), jumps to two park segments far east (13.48..13.50),
    // passing through the home zone in between so redaction produces two disjoint surviving segments.
    const fullTrack: [number, number][] = [
      [52.52, 13.3],
      [52.5205, 13.301],
      [52.52, 13.48],
      [52.521, 13.488],
      [52.52, 13.3],
      [52.525, 13.485],
      [52.526, 13.495],
    ];
    const redacted = redactRoute(fullTrack, [{ centerLat: 52.52, centerLng: 13.3, radiusM: 500 }]);
    expect(redacted.segmentPolylines).toHaveLength(2);

    const segments = decodeRouteSegments(redacted.segmentPolylines);
    expect(segments).toHaveLength(2);

    // GeoJSON must contain two separate LineString features so no line bridges across the redacted zone.
    const geoJson = buildRouteSegmentsGeoJson(segments);
    expect(geoJson.type).toBe('FeatureCollection');
    expect(geoJson.features).toHaveLength(2);
    expect(geoJson.features[0]?.geometry.type).toBe('LineString');
    expect(geoJson.features[1]?.geometry.type).toBe('LineString');
    expect(geoJson.features[0]?.properties.segmentIndex).toBe(0);
    expect(geoJson.features[1]?.properties.segmentIndex).toBe(1);

    // Bounds must cover ONLY the surviving east segments (13.48..13.495) and strictly exclude the home zone (13.30).
    const bounds = multiSegmentBounds(segments);
    expect(bounds).not.toBeNull();
    expect(bounds![0][0]).toBeGreaterThan(13.47);
    expect(bounds![1][0]).toBeLessThan(13.5);
    expect(bounds![0][1]).toBeCloseTo(52.52, 3);
    expect(bounds![1][1]).toBeCloseTo(52.526, 3);

    // SVG fallback emits one disjoint path per surviving segment.
    const svg = projectRouteSegmentsSvg(segments, 600, 320, 24);
    expect(svg).not.toBeNull();
    expect(svg!.paths).toHaveLength(2);
    expect(svg!.paths.every((d) => d.startsWith('M'))).toBe(true);
  });

  it('drops empty, malformed and single-point segments and returns null bounds when nothing survives', () => {
    const singlePoint = encodePolyline([[52.52, 13.405]]);
    expect(decodeRouteSegments([])).toEqual([]);
    expect(decodeRouteSegments(null)).toEqual([]);
    expect(decodeRouteSegments(['', 'invalid_truncated_', singlePoint])).toEqual([]);
    expect(multiSegmentBounds([])).toBeNull();
    expect(multiSegmentBounds([[[13.405, 52.52]]])).toBeNull();
    expect(buildRouteSegmentsGeoJson([]).features).toEqual([]);
    expect(projectRouteSegmentsSvg([], 600, 320)).toBeNull();
  });
});
