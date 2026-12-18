import { type RefObject, useEffect, useRef, useState } from 'react';

/**
 * Measures a chart container's responsive CSS pixel width using `ResizeObserver`.
 * SSR and initial hydration start at `defaultWidth` (640) so server and client markup match cleanly.
 */
export function useChartWidth(
  defaultWidth = 640,
  minWidth = 220,
): {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly width: number;
} {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(defaultWidth);

  useEffect(() => {
    const el = containerRef.current;
    if (el === null) return;

    const update = (rawWidth: number) => {
      const rounded = Math.round(rawWidth);
      if (Number.isFinite(rounded) && rounded > 0) {
        const clamped = Math.max(minWidth, rounded);
        setWidth((prev) => (Math.abs(prev - clamped) >= 1 ? clamped : prev));
      }
    };

    update(el.getBoundingClientRect().width || el.clientWidth);

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        update(entry.contentRect.width);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [minWidth]);

  return { containerRef, width };
}

/**
 * Converts a pointer event's viewport coordinates into the SVG viewBox's X coordinate.
 * Uses the inverse SVG screen transform when available, falling back to `xMidYMid meet` scaling.
 */
export function pointerClientToSvgX(
  clientX: number,
  clientY: number,
  svg: SVGSVGElement,
  viewBoxWidth: number,
  viewBoxHeight: number,
): number | null {
  const ctm = typeof svg.getScreenCTM === 'function' ? svg.getScreenCTM() : null;
  if (ctm !== null && ctm.a !== 0) {
    const inv = ctm.inverse();
    const x = inv.a * clientX + inv.c * clientY + inv.e;
    if (Number.isFinite(x)) return x;
  }
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const scale = Math.min(rect.width / viewBoxWidth, rect.height / viewBoxHeight);
  if (scale <= 0) return null;
  const offsetX = (rect.width - viewBoxWidth * scale) / 2;
  return (clientX - rect.left - offsetX) / scale;
}

/** Returns the index of the item whose `x` coordinate is closest to `targetX` (`-1` if empty). */
export function nearestXIndex(items: readonly { readonly x: number }[], targetX: number): number {
  if (items.length === 0) return -1;
  let best = 0;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < items.length; i++) {
    const dist = Math.abs(items[i]!.x - targetX);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}
