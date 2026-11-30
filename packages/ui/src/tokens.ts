/**
 * The design tokens: "Nordic Fjord", from the owner's Stitch design (docs/design/design-system.md), light and dark.
 * `generate-css.mjs` writes them as `tokens.css` (`--enduva-*` variables) and `generate-apple-colors.mjs` as the
 * Xcode color sets, so the web, the landing page and the Apple apps share one palette.
 */
export const tokens = {
  colors: {
    light: {
      background: '#F7FAFD',
      surface: '#FFFFFF',
      surfaceMuted: '#F1F4F7',
      surfaceStrong: '#E5E8EB',
      text: '#181C1E',
      muted: '#41474D',
      primary: '#00324B',
      onPrimary: '#FFFFFF',
      primaryContainer: '#1B4965',
      onPrimaryContainer: '#FFFFFF',
      secondary: '#984800',
      onSecondary: '#FFFFFF',
      /** Graphics only (3:1 on white): bars, dots, large icons. Amber text uses `secondary`. */
      accent: '#E07A2F',
      onAccent: '#101416',
      border: '#C1C7CE',
      outline: '#72787E',
      success: '#1B4965',
      warning: '#B45309',
      danger: '#BA1A1A',
    },
    dark: {
      background: '#101416',
      surface: '#1C2023',
      surfaceMuted: '#181C1E',
      surfaceStrong: '#262B2D',
      text: '#E0E3E6',
      muted: '#C1C7CE',
      primary: '#A1CCED',
      onPrimary: '#00344E',
      primaryContainer: '#1B4965',
      onPrimaryContainer: '#FFFFFF',
      secondary: '#FFB689',
      onSecondary: '#512300',
      accent: '#E07A2F',
      onAccent: '#101416',
      border: '#41474D',
      outline: '#8B9198',
      success: '#A1CCED',
      warning: '#F0BD81',
      danger: '#FFB4AB',
    },
  },
  radii: { sm: '0.25rem', md: '0.5rem', lg: '0.75rem', xl: '1.5rem', pill: '9999px' },
  space: { 0: '0', 1: '0.25rem', 2: '0.5rem', 3: '0.75rem', 4: '1rem', 6: '1.5rem', 8: '2rem', 12: '3rem', 16: '4rem' },
  fonts: {
    heading: "'Manrope Variable', Manrope, system-ui, sans-serif",
    body: "'Source Sans 3 Variable', 'Source Sans 3', system-ui, sans-serif",
  },
  /** Font sizes; line heights and weights are in docs/design/design-system.md. */
  type: {
    labelSm: '0.75rem',
    bodySm: '0.8125rem',
    labelLg: '0.875rem',
    bodyMd: '0.9375rem',
    bodyLg: '1.0625rem',
    headlineSm: '1.125rem',
    headlineMd: '1.5rem',
    metricLg: '1.75rem',
    headlineLg: '2.25rem',
    display: '3rem',
  },
  motion: { stateChange: '100ms ease-out', surfaceEnter: '220ms cubic-bezier(0.2, 0, 0, 1)' },
} as const;

export type DesignTokens = typeof tokens;
