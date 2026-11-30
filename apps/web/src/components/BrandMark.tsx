/**
 * The Stitch "Enduva Nordic" mark: a bolt in a rounded fjord-blue square (docs/design/stitch/landing.html).
 * The bolt is Material Symbols Outlined `bolt` (`@material-symbols/svg-400` 0.49.0, Apache License 2.0;
 * full text and notice in public/licenses/, served at /licenses/; same as apps/landing).
 * Decorative: the link around it carries the label. Colors follow the Fjord tokens, also in dark mode.
 */
export function BrandMark({ size = 32, className = '' }: Readonly<{ size?: number; className?: string }>) {
  return (
    <svg
      className={`brand-mark ${className}`}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
    >
      <rect className="brand-mark-tile" width="32" height="32" rx="8" />
      <path
        className="brand-mark-bolt"
        transform="translate(7 25) scale(0.01875)"
        d="m393-165 279-335H492l36-286-253 366h154l-36 255Zm-73 85 40-280H160l360-520h80l-40 320h240L400-80h-80Zm154-396Z"
      />
    </svg>
  );
}
