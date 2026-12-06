import * as z from 'zod';

// Watch device session (task 2.8a, ADR-0005): link codes, the exchange for the Watch's own session, and the device
// list with revocation.

/** A link code: 32 random bytes, base64url without padding. */
export const DEVICE_LINK_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** How many Watch devices an account may have active at once. */
export const DEVICE_MAX_WATCHES = 5;
export const DEVICE_NAME_MAX_LENGTH = 64;

const isPrintable = (value: string) => value.isWellFormed() && !/\p{Cc}/u.test(value);

/** A new single-use link code for the Watch, valid until `expiresAt` (two minutes). */
export const DeviceLink = z
  .object({
    code: z.string().regex(DEVICE_LINK_CODE_PATTERN),
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'DeviceLink' });
export type DeviceLink = z.output<typeof DeviceLink>;

/** What the Watch sends to exchange a link code for its own session. */
export const DeviceExchange = z
  .strictObject({
    code: z.string().regex(DEVICE_LINK_CODE_PATTERN),
    name: z.string().trim().min(1).max(DEVICE_NAME_MAX_LENGTH).refine(isPrintable).optional(),
  })
  .meta({ id: 'DeviceExchange' });
export type DeviceExchange = z.output<typeof DeviceExchange>;

/**
 * The Watch's own Supabase session, registered as a device. The Watch keeps the tokens in its Keychain and refreshes
 * them at Auth itself. `expiresAt` is the access token's expiry.
 */
export const DeviceSession = z
  .object({
    deviceId: z.uuid(),
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1),
    expiresAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'DeviceSession' });
export type DeviceSession = z.output<typeof DeviceSession>;

export const DeviceKind = z.enum(['iphone', 'watch', 'web']).meta({ id: 'DeviceKind' });
export type DeviceKind = z.output<typeof DeviceKind>;

/** An active device. `current` is the device of the requesting session. */
export const Device = z
  .object({
    id: z.uuid(),
    kind: DeviceKind,
    name: z.string().nullable(),
    current: z.boolean(),
    createdAt: z.iso.datetime({ offset: true }),
    lastSeenAt: z.iso.datetime({ offset: true }).nullable(),
  })
  .meta({ id: 'Device' });
export type Device = z.output<typeof Device>;

export const DeviceList = z.object({ items: z.array(Device) }).meta({ id: 'DeviceList' });
export type DeviceList = z.output<typeof DeviceList>;
