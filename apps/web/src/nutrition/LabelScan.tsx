import type { NutritionLabel } from '@enduva/api-client';
import { AI_RECOGNITION_MAX_PHOTO_BYTES, normaliseBarcode } from '@enduva/contracts';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { secondaryButton, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { getFoodDetail } from './foods.functions';
import { isGtin } from './gtin';
import { type LabelScanError, readLabelScan, startLabelScan } from './label.functions';

// "From photo" on the custom-food form (#472): the photo of a nutrition label goes to the API (signed upload, then
// one synchronous read), and the result pre-fills the form; nothing is saved until the user saves. The barcode is
// decoded in the browser where `BarcodeDetector` exists, with the model's digits as the fallback. A barcode Open Food
// Facts knows is offered instead.

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const BARCODE_FORMATS = ['ean_13', 'ean_8', 'upc_a'];

interface DetectedBarcode {
  readonly rawValue: string;
}
interface BarcodeDetectorLike {
  detect(image: ImageBitmapSource): Promise<DetectedBarcode[]>;
}
interface BarcodeDetectorClass {
  new (options: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats(): Promise<string[]>;
}

/** The first valid GTIN in the photo, if the browser can decode barcodes; `null` otherwise or on any failure. */
export async function detectBarcode(photo: Blob): Promise<string | null> {
  const Detector = (globalThis as { BarcodeDetector?: BarcodeDetectorClass }).BarcodeDetector;
  if (Detector === undefined) return null;
  try {
    const supported = await Detector.getSupportedFormats();
    const formats = BARCODE_FORMATS.filter((format) => supported.includes(format));
    if (formats.length === 0) return null;
    const bitmap = await createImageBitmap(photo);
    try {
      const codes = await new Detector({ formats }).detect(bitmap);
      return codes.map((code) => code.rawValue.replace(/\D/g, '')).find(isGtin) ?? null;
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

type ScanState = 'idle' | 'reading' | 'done' | { error: LabelScanError | 'too_large' | 'upload_failed' };

const errorText = (error: LabelScanError | 'too_large' | 'upload_failed'): string => {
  switch (error) {
    case 'ai_consent_required':
      return m.label_scan_ai_consent();
    case 'consent_required':
      return m.label_scan_health_consent();
    case 'quota_exceeded':
      return m.label_scan_quota();
    case 'busy':
      return m.label_scan_busy();
    case 'not_configured':
      return m.label_scan_not_configured();
    case 'unreadable':
      return m.label_scan_unreadable();
    case 'not_a_photo':
      return m.label_scan_not_a_photo();
    case 'too_large':
      return m.label_scan_too_large();
    case 'signed_out':
    case 'account_changed':
      return m.label_scan_signed_out();
    case 'upload_failed':
    case 'unavailable':
      return m.label_scan_failed();
  }
};

/** The "From photo" button and its status; `onRead` gets the label, its barcode from the browser if it found one. */
export function LabelScan({ userId, onRead }: Readonly<{ userId: string; onRead: (label: NutritionLabel) => void }>) {
  const hydrated = useHydrated();
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<ScanState>('idle');
  const [offFood, setOffFood] = useState<{ ref: string; name: string } | null>(null);

  async function scan(photo: File) {
    setOffFood(null);
    if (!PHOTO_TYPES.includes(photo.type)) return setState({ error: 'not_a_photo' });
    if (photo.size > AI_RECOGNITION_MAX_PHOTO_BYTES) return setState({ error: 'too_large' });
    setState('reading');
    const detected = detectBarcode(photo);
    const started = await startLabelScan({ data: { userId } });
    if (!started.ok) return setState({ error: started.error });
    const put = await fetch(started.data.upload.url, {
      method: 'PUT',
      body: photo,
      headers: { 'content-type': photo.type },
      credentials: 'omit',
    }).catch(() => undefined);
    if (put === undefined || !put.ok) return setState({ error: put?.status === 413 ? 'too_large' : 'upload_failed' });
    const read = await readLabelScan({ data: { userId, id: started.data.id } });
    if (!read.ok) return setState({ error: read.error });
    const barcode = (await detected) ?? read.data.barcode;
    onRead({ ...read.data, barcode });
    setState('done');
    if (barcode === null) return;
    const locale = getLocale() === 'de' ? 'de' : 'en';
    const food = await getFoodDetail({ data: { userId, locale, source: 'off', ref: normaliseBarcode(barcode) } });
    if (food.ok) setOffFood({ ref: food.data.ref, name: food.data.name });
  }

  return (
    <div className="flex flex-col gap-2 sm:col-span-3">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={`${secondaryButton} min-h-11 gap-2`}
          disabled={!hydrated || state === 'reading'}
          onClick={() => input.current?.click()}
        >
          <Icon name="uploadFile" size={18} />
          {m.label_scan_button()}
        </button>
        <input
          ref={input}
          type="file"
          accept={PHOTO_TYPES.join(',')}
          capture="environment"
          className="sr-only"
          tabIndex={-1}
          aria-label={m.label_scan_button()}
          onChange={(event) => {
            const photo = event.target.files?.[0];
            event.target.value = '';
            if (photo !== undefined) void scan(photo);
          }}
        />
        <span className="text-small text-muted">{m.label_scan_hint()}</span>
      </div>
      <div aria-live="polite">
        {state === 'reading' && <p role="status">{m.label_scan_reading()}</p>}
        {state === 'done' && <p role="status">{m.label_scan_done()}</p>}
        {typeof state === 'object' && (
          <p role="alert" className="text-danger">
            {errorText(state.error)}
            {(state.error === 'ai_consent_required' || state.error === 'consent_required') && (
              <>
                {' '}
                <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
                  {m.endurance_consent_link()}
                </Link>
              </>
            )}
          </p>
        )}
        {offFood !== null && (
          <p role="status" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            {m.label_scan_off_found({ name: offFood.name })}
            <Link
              to="/nutrition/foods/$source/$ref"
              params={{ source: 'off', ref: offFood.ref }}
              className="font-semibold text-primary underline"
            >
              {m.label_scan_off_use()}
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
