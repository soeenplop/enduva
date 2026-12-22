/**
 * The design tokens: "Nordic Fjord", from the owner's Stitch design (docs/design/design-system.md), light and dark.
 * `generate-css.mjs` writes them as `tokens.css` (`--enduva-*` variables) and `generate-apple-colors.mjs` as the
 * Xcode color sets, so the web, the landing page and the Apple apps share one palette.
 */
export const tokens = {
  colors: {
    light: {
      background: '#F1F5F3',
      surface: '#FFFFFF',
      surfaceMuted: '#EDF4F1',
      surfaceStrong: '#E3EDE8',
      text: '#112F30',
      muted: '#496360',
      primary: '#09594F',
      onPrimary: '#FFFFFF',
      primaryContainer: '#103E39',
      onPrimaryContainer: '#FFFFFF',
      secondary: '#984800',
      onSecondary: '#FFFFFF',
      /** Graphics only (3:1 on white): bars, dots, large icons. Amber text uses `secondary`. */
      accent: '#E07A2F',
      onAccent: '#101416',
      border: '#CCDCD7',
      outline: '#72787E',
      success: '#103E39',
      warning: '#AF5008',
      danger: '#BA1A1A',
    },
    dark: {
      background: '#091817',
      surface: '#122522',
      surfaceMuted: '#172E2C',
      surfaceStrong: '#28433D',
      text: '#EFF8F4',
      muted: '#B1C9C4',
      primary: '#8DDCCC',
      onPrimary: '#092D27',
      primaryContainer: '#103E39',
      onPrimaryContainer: '#FFFFFF',
      secondary: '#FFB689',
      onSecondary: '#512300',
      accent: '#E07A2F',
      onAccent: '#101416',
      border: '#33504A',
      outline: '#8B9198',
      success: '#8DDCCC',
      warning: '#F0BD81',
      danger: '#FFB4AB',
    },
  },
  radii: { sm: '0.25rem', md: '0.5rem', lg: '1.1875rem', xl: '1.5rem', pill: '9999px' },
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
