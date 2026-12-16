import { ThresholdOverrideUpdate } from '@enduva/contracts';
import { zonesFromHeartRateReserve, zonesFromMaxHeartRate } from '@enduva/domain';
import * as z from 'zod';
import { formText } from '../components/form';

const DaySchema = z.iso.date();

/** Converts a speed in m/s into a `m:ss` clock string per `unitM` metres (1000 for run pace, 100 for swim CSS). */
export function speedToClock(mps: number, unitM: number): string {
  if (!Number.isFinite(mps) || mps <= 0) return '';
  const totalSeconds = Math.round(unitM / mps);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** Parses a `mm:ss` (or `m:ss`) pace string per `unitM` metres into a speed in m/s; `null` if malformed. */
export function clockToSpeed(clock: string, unitM: number): number | null {
  const match = /^\s*(\d{1,2}):([0-5]\d)\s*$/.exec(clock);
  if (!match) return null;
  const totalSeconds = Number(match[1]) * 60 + Number(match[2]);
  if (totalSeconds <= 0) return null;
  return unitM / totalSeconds;
}

/** Formats a threshold value in user-facing units (`bpm`, `/km`, `/100 m`). */
export function formatThresholdValue(key: string, value: number): string {
  switch (key) {
    case 'thresholdSpeedMps':
      return `${speedToClock(value, 1000)} /km`;
    case 'cssMps':
      return `${speedToClock(value, 100)} /100 m`;
    default:
      return `${Math.round(value)} bpm`;
  }
}

/** Computes derived 5-zone bpm boundaries when custom boundaries aren't set (`hr_reserve` first, else `max_hr`). */
export function derivedZoneBoundaries(hrMax: number | null, hrRest: number | null): number[] | null {
  if (hrMax === null || !Number.isFinite(hrMax) || hrMax <= 0) return null;
  const raw =
    hrRest !== null && Number.isFinite(hrRest) && hrRest > 0 && hrRest < hrMax
      ? zonesFromHeartRateReserve(hrMax, hrRest)
      : zonesFromMaxHeartRate(hrMax);
  return raw.map((bpm) => Math.round(bpm));
}

export type ParsedThresholdOverride =
  | { readonly ok: true; readonly validFrom: string; readonly data: ThresholdOverrideUpdate }
  | { readonly ok: false };

function optionalNumber(raw: string): number | null | 'invalid' {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : 'invalid';
}

/**
 * Parses the threshold & heart-rate zone form against `ThresholdOverrideUpdate`. Empty fields become `null` (falling
 * back to older overrides or automatic estimates); zone boundaries must either all four be provided or all be empty.
 */
export function parseThresholdOverrideForm(form: FormData): ParsedThresholdOverride {
  const validFromRaw = formText(form, 'validFrom').trim();
  const validFrom = DaySchema.safeParse(validFromRaw);
  if (!validFrom.success) return { ok: false };

  const hrMax = optionalNumber(formText(form, 'hrMax'));
  const hrRest = optionalNumber(formText(form, 'hrRest'));
  const lthr = optionalNumber(formText(form, 'lthr'));
  if (hrMax === 'invalid' || hrRest === 'invalid' || lthr === 'invalid') return { ok: false };

  const paceRaw = formText(form, 'thresholdPace').trim();
  const thresholdSpeedMps = paceRaw === '' ? null : clockToSpeed(paceRaw, 1000);
  if (paceRaw !== '' && thresholdSpeedMps === null) return { ok: false };

  const cssRaw = formText(form, 'cssPace').trim();
  const cssMps = cssRaw === '' ? null : clockToSpeed(cssRaw, 100);
  if (cssRaw !== '' && cssMps === null) return { ok: false };

  const zoneInputs = ['zone1', 'zone2', 'zone3', 'zone4'].map((name) => optionalNumber(formText(form, name)));
  if (zoneInputs.some((z) => z === 'invalid')) return { ok: false };
  const filledZones = zoneInputs.filter((z): z is number => typeof z === 'number');
  if (filledZones.length !== 0 && filledZones.length !== 4) return { ok: false };

  const candidate = {
    hrMax,
    hrRest,
    lthr,
    thresholdSpeedMps,
    cssMps,
    hrZoneBoundaries: filledZones.length === 4 ? filledZones : null,
  };
  const parsed = ThresholdOverrideUpdate.safeParse(candidate);
  return parsed.success ? { ok: true, validFrom: validFrom.data, data: parsed.data } : { ok: false };
}
