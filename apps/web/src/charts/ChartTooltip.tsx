export type SwatchKind = 'solid' | 'dashed' | 'dotted' | 'filled-dot' | 'hollow-dot' | 'bar';

export interface ChartTooltipEntry {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly color: string;
  /** Non-colour-only visual encoding matching the plotted series. */
  readonly swatch?: SwatchKind;
}

/**
 * Floating tooltip anchored to the active crosshair X position inside a `relative` chart container.
 * Clamp both edges to the chart container, including narrow phone screens.
 */
export function ChartTooltip({
  heading,
  entries,
  xRatio,
}: Readonly<{
  heading: string;
  entries: readonly ChartTooltipEntry[];
  /** Normalized horizontal position in `[0, 1]` across the chart container. */
  xRatio: number;
}>) {
  if (entries.length === 0) return null;
  const clamped = Math.max(0.04, Math.min(0.96, Number.isFinite(xRatio) ? xRatio : 0.5));
  return (
    <div
      data-chart-tooltip=""
      style={{ left: `clamp(0px, calc(${clamped * 100}% - 6.5rem), max(0px, 100% - 13rem))` }}
      className="pointer-events-none absolute top-2 z-10 w-52 max-w-full rounded-md border border-border bg-surface/95 px-2.5 py-1.5 text-caption shadow-sm backdrop-blur-xs motion-safe:transition-[left] motion-safe:duration-75"
    >
      <p className="mb-1 font-semibold text-text tabular-nums">{heading}</p>
      <dl className="flex flex-col gap-0.5">
        {entries.map((entry) => (
          <div key={entry.key} className="flex items-center justify-between gap-3">
            <dt className="flex min-w-0 items-center gap-1.5 text-muted">
              <SeriesSwatch color={entry.color} kind={entry.swatch ?? 'solid'} />
              <span className="truncate">{entry.label}</span>
            </dt>
            <dd className="shrink-0 font-semibold text-text tabular-nums">{entry.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Distinct non-colour-only series swatch (dash pattern, hollow/filled dot, or bar block) for legends and tooltips. */
export function SeriesSwatch({ color, kind }: Readonly<{ color: string; kind: SwatchKind }>) {
  switch (kind) {
    case 'hollow-dot':
      return (
        <span
          aria-hidden="true"
          className="inline-block size-2.5 shrink-0 rounded-pill border-[1.5px] bg-surface"
          style={{ borderColor: color }}
        />
      );
    case 'filled-dot':
      return (
        <span
          aria-hidden="true"
          className="inline-block size-2.5 shrink-0 rounded-pill border-[1.5px]"
          style={{ background: color, borderColor: color }}
        />
      );
    case 'bar':
      return (
        <span aria-hidden="true" className="inline-block size-2.5 shrink-0 rounded-xs" style={{ background: color }} />
      );
    case 'dashed':
      return (
        <span
          aria-hidden="true"
          className="inline-block h-0 w-4 shrink-0 border-t-2 border-dashed"
          style={{ borderColor: color }}
        />
      );
    case 'dotted':
      return (
        <span
          aria-hidden="true"
          className="inline-block h-0 w-4 shrink-0 border-t-2 border-dotted"
          style={{ borderColor: color }}
        />
      );
    case 'solid':
      return (
        <span
          aria-hidden="true"
          className="inline-block h-0.5 w-4 shrink-0 rounded-pill"
          style={{ background: color }}
        />
      );
  }
}
