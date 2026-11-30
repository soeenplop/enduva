import { m } from '../paraglide/messages.js';
import { Icon } from './icons';

/**
 * The design's primary "Log" action (workouts, sets, meals). Nothing can be logged in the web app yet, so it is shown
 * disabled and says so; it becomes a menu once logging ships. `compact` is the 36 px top-bar size, whose label gives
 * way to the icon on the narrowest phones.
 */
export function CaptureButton({ compact = false }: Readonly<{ compact?: boolean }>) {
  return (
    <button
      type="button"
      disabled
      className={`inline-flex shrink-0 items-center justify-center gap-1 rounded-md border border-primary bg-primary font-semibold text-on-primary disabled:cursor-not-allowed disabled:opacity-60 ${compact ? 'h-9 px-3 text-label' : 'min-h-10 gap-2 px-4 py-2 text-label'}`}
    >
      <Icon name="add" size={compact ? 18 : 20} />
      <span className={compact ? 'max-[22.5rem]:sr-only' : undefined}>{m.capture()}</span>
      <span className="sr-only">{m.capture_soon()}</span>
    </button>
  );
}
