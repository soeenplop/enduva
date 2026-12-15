// Initial Auth configuration of the hosted production project (roadmap 0.12b, docs/runbooks/supabase-bootstrap.md).
// Run by the owner only. Without --apply it changes nothing: it prints the difference between the project's Auth
// config and the desired one below, whether the project signs tokens with an ES256 key, and which Storage buckets
// differ from tools/storage-buckets.mjs. --apply sends only the differing fields (Management API PATCH) and creates or
// corrects the buckets (Storage API, never deleting one), so a second run finds nothing to do. --verify checks from
// outside, with the publishable key, that /settings reports sign-up off and only then that a sign-up request is
// refused, and with the secret key that the buckets match (ADR-0010: no migration creates them any more).
//
// The desired values mirror supabase/config.toml (0.9b), with the production URLs. Keep the two in step.
//
// Env:  SUPABASE_ACCESS_TOKEN, SUPABASE_PROJECT_REF       always
//       TURNSTILE_SECRET                                   dry run and --apply (production Turnstile secret)
//       RESEND_API_KEY                                     dry run and --apply (sending-only Resend API key)
//       SMTP_ADMIN_EMAIL                                   optional sender address, default noreply@enduva.de
//       GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET             optional; without them Google stays disabled
//       APPLE_SIGNIN_TEAM_ID, APPLE_SIGNIN_KEY_ID,         --rotate-apple only
//       APPLE_SIGNIN_P8 (base64 of the .p8 PEM)
//       SUPABASE_SECRET_KEY                                dry run, --apply and --verify (Storage buckets)
//       SUPABASE_PUBLISHABLE_KEY                           --verify
//       --buckets needs only SUPABASE_PROJECT_REF and SUPABASE_SECRET_KEY: the buckets alone, Auth untouched
// Usage: node tools/supabase-auth-bootstrap.mjs [--apply | --verify | --rotate-apple]
//        node tools/supabase-auth-bootstrap.mjs --buckets [--apply]
//        node tools/supabase-auth-bootstrap.mjs --self-test
//
// Sign in with Apple (task 0.14, 06-deployment → Supabase): Apple's client secret is a JWT signed with the .p8 that
// lives at most six months. Only --rotate-apple writes Apple's fields: it makes a fresh secret (valid 180 days),
// checks it with Apple first (a dummy code must fail with `invalid_grant`, which means the secret was accepted, not
// `invalid_client`) and only then sets it. The plain bootstrap leaves Apple alone. The scheduled workflow
// .github/workflows/apple-secret-rotation.yml runs --rotate-apple monthly. The secret is never printed, and neither
// is an error body of the Management API (it could echo what was sent): errors carry method, path, status and a code.
import { createPrivateKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { bucketDifferences, ensureBuckets } from './storage-buckets.mjs';

const APP = 'https://app.enduva.de';
// The API verifies ES256 by default (AUTH_JWT_ALGORITHM), so production must sign with ES256.
const SIGNING_ALGORITHM = 'ES256';
const template = (name) => readFileSync(new URL(`../supabase/templates/${name}.html`, import.meta.url), 'utf8');

/** Apple client IDs: the web Services ID first (Auth's OAuth flow uses it), then the iOS bundle ID (`id_token`). */
export const APPLE_CLIENT_IDS = ['de.enduva.web', 'de.enduva.app'];
const APPLE_SECRET_TTL_S = 180 * 24 * 3600;

const base64url = (value) => Buffer.from(value).toString('base64url');

/** The `.p8` as configured: base64 of the PEM (Dokploy, Actions), or the PEM itself. */
export function applePrivateKey(value) {
  const pem = value.includes('-----BEGIN') ? value : Buffer.from(value, 'base64').toString('utf8');
  return createPrivateKey(pem.replaceAll('\\n', '\n'));
}

/** Apple's client secret for `clientId`: an ES256 JWT (`iss` team, `sub` client ID, `aud` Apple), valid 180 days. */
export function appleClientSecret(env, clientId = APPLE_CLIENT_IDS[0], now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: env.APPLE_SIGNIN_KEY_ID }));
  const payload = base64url(
    JSON.stringify({
      iss: env.APPLE_SIGNIN_TEAM_ID,
      iat,
      exp: iat + APPLE_SECRET_TTL_S,
      aud: 'https://appleid.apple.com',
      sub: clientId,
    }),
  );
  const signature = sign('sha256', Buffer.from(`${header}.${payload}`), {
    key: applePrivateKey(env.APPLE_SIGNIN_P8),
    dsaEncoding: 'ieee-p1363',
  });
  return `${header}.${payload}.${signature.toString('base64url')}`;
}

/** The Apple fields with a fresh client secret. */
export function appleConfig(env, now = Date.now()) {
  return {
    external_apple_enabled: true,
    external_apple_client_id: APPLE_CLIENT_IDS.join(','),
    external_apple_secret: appleClientSecret(env, APPLE_CLIENT_IDS[0], now),
    external_apple_skip_nonce_check: false,
  };
}

/** Desired Auth config, in the Management API's field names. */
export function desiredConfig(env, readTemplate = template) {
  const google = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  return {
    site_url: APP,
    // The web app's callback and confirm pages, and the iOS app's OAuth callback (apps/apple, ENDUVA_OAUTH_CALLBACK_URL).
    uri_allow_list: `${APP}/auth/callback,${APP}/auth/confirm,de.enduva.app://auth-callback`,
    // G1.0 sign-up lock: on from the start. Existing (synthetic) users can still sign in.
    disable_signup: true,
    external_anonymous_users_enabled: false,
    security_manual_linking_enabled: false,
    external_phone_enabled: false,
    external_email_enabled: true,
    mailer_autoconfirm: false,
    mailer_secure_email_change_enabled: true,
    password_min_length: 8,
    jwt_exp: 3600,
    refresh_token_rotation_enabled: true,
    security_refresh_token_reuse_interval: 10,
    security_captcha_enabled: true,
    security_captcha_provider: 'turnstile',
    security_captcha_secret: env.TURNSTILE_SECRET,
    external_google_enabled: google,
    external_google_skip_nonce_check: false,
    // Custom SMTP: Resend, EU region (runbook). The password is a sending-only Resend API key.
    smtp_host: 'smtp.resend.com',
    smtp_port: '465',
    smtp_user: 'resend',
    smtp_pass: env.RESEND_API_KEY,
    smtp_admin_email: env.SMTP_ADMIN_EMAIL || 'noreply@enduva.de',
    smtp_sender_name: 'Enduva',
    mailer_subjects_confirmation: 'Enduva: confirm your email address · Bestätige deine E-Mail-Adresse',
    mailer_templates_confirmation_content: readTemplate('confirmation'),
    mailer_subjects_magic_link: 'Enduva: your sign-in link · Dein Anmeldelink',
    mailer_templates_magic_link_content: readTemplate('magic_link'),
    ...(google && {
      external_google_client_id: env.GOOGLE_CLIENT_ID,
      external_google_secret: env.GOOGLE_CLIENT_SECRET,
    }),
  };
}

/** Fields whose current value differs from the desired one. */
export function diff(current, desired) {
  return Object.fromEntries(Object.entries(desired).filter(([key, value]) => current[key] !== value));
}

/** Fields never printed: their values are secrets. */
export const isSecret = (key) => /secret|pass/.test(key);

const show = (key, value) => (isSecret(key) ? '<redacted>' : JSON.stringify(value)?.slice(0, 80));

/** True if an ES256 key signs new tokens. */
export function signingKeysOk(keys) {
  return keys.some((k) => k.status === 'in_use' && k.algorithm === SIGNING_ALGORITHM);
}

function need(env, ...names) {
  const missing = names.filter((n) => !env[n]);
  if (missing.length > 0) throw new Error(`Missing env: ${missing.join(', ')}`);
}

/**
 * The only error codes ever printed: Apple's OAuth codes and the generic ones the Management API answers with. An
 * upstream field could echo a submitted credential, so anything else is `unknown`.
 */
export const KNOWN_CODES = new Set([
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
  'validation_failed',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'rate_limited',
  'internal_error',
]);

/** The code of an error body (`error_code`, `code` or `error`) if it is a known one, else `unknown`. */
export function errorCode(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return 'unknown';
  }
  const code = body?.error_code ?? body?.code ?? body?.error;
  return typeof code === 'string' && KNOWN_CODES.has(code) ? code : 'unknown';
}

/** A failed Management API call, without its body: it could echo submitted values (secrets). */
export function managementError(method, path, status, text) {
  return new Error(`${method} ${path}: HTTP ${status} (${errorCode(text)})`);
}

async function call(method, path, body) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${process.env.SUPABASE_PROJECT_REF}${path}`, {
    method,
    headers: { authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!res.ok) throw managementError(method, path, res.status, await res.text());
  return res.json();
}

/** The hosted project's Storage, as tools/storage-buckets.mjs reaches it. */
const storageProject = () => ({
  url: `https://${process.env.SUPABASE_PROJECT_REF}.supabase.co`,
  secretKey: process.env.SUPABASE_SECRET_KEY,
});

async function bootstrap(apply) {
  need(
    process.env,
    'SUPABASE_ACCESS_TOKEN',
    'SUPABASE_PROJECT_REF',
    'SUPABASE_SECRET_KEY',
    'TURNSTILE_SECRET',
    'RESEND_API_KEY',
  );
  const desired = desiredConfig(process.env);
  const changes = diff(await call('GET', '/config/auth'), desired);
  const keys = Object.keys(changes);
  console.log(keys.length === 0 ? 'Auth config: up to date.' : `Auth config: ${keys.length} field(s) differ:`);
  for (const key of keys) console.log(`  ${key} -> ${show(key, changes[key])}`);
  if (apply && keys.length > 0) {
    await call('PATCH', '/config/auth', changes);
    const left = Object.keys(diff(await call('GET', '/config/auth'), desired)).filter((k) => !isSecret(k));
    if (left.length > 0) throw new Error(`Still differing after the update: ${left.join(', ')}`);
    console.log('Auth config: updated.');
  } else if (!apply && keys.length > 0) {
    console.log('Dry run: nothing changed. Run again with --apply to update these fields.');
  }
  const { keys: signingKeys = [] } = await call('GET', '/config/auth/signing-keys');
  for (const k of signingKeys) console.log(`  signing key ${k.id}: ${k.algorithm}, ${k.status}`);
  if (!signingKeysOk(signingKeys)) {
    console.error('ACTION NEEDED: no ES256 key in use. Rotate to ES256 in the dashboard (see the runbook).');
    process.exitCode = 1;
  } else {
    console.log('JWT signing: ES256 key in use.');
  }
  await syncBuckets(apply);
}

/**
 * The Storage buckets only, through the Storage API (`--buckets`): never the Management API, so Auth's configuration
 * stays as it is. The cutover prepares the buckets this way (docs/runbooks/cutover.md).
 */
async function syncBuckets(apply, fetchImpl = fetch) {
  need(process.env, 'SUPABASE_PROJECT_REF', 'SUPABASE_SECRET_KEY');
  const buckets = apply
    ? await ensureBuckets(storageProject(), fetchImpl)
    : await bucketDifferences(storageProject(), fetchImpl);
  if (buckets.length === 0) console.log('Storage buckets: up to date.');
  for (const { id, problem } of buckets) console.log(`  bucket ${id}: ${apply ? 'created or corrected' : problem}`);
  if (!apply && buckets.length > 0) console.log('Dry run: no bucket changed. Run again with --apply.');
}

/** Whether Apple accepts `secret` for the Services ID: a dummy code must be refused as `invalid_grant`. */
async function appleAccepts(secret) {
  const res = await fetch('https://appleid.apple.com/auth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: APPLE_CLIENT_IDS[0],
      client_secret: secret,
      code: 'enduva-rotation-check',
      grant_type: 'authorization_code',
    }),
  });
  const error = errorCode(await res.text());
  console.log(`Apple token check -> HTTP ${res.status}, error = ${error}`);
  return error === 'invalid_grant';
}

/** Sets a fresh Apple client secret (and the other Apple fields) after Apple accepted it. */
async function rotateApple() {
  need(
    process.env,
    'SUPABASE_ACCESS_TOKEN',
    'SUPABASE_PROJECT_REF',
    'APPLE_SIGNIN_TEAM_ID',
    'APPLE_SIGNIN_KEY_ID',
    'APPLE_SIGNIN_P8',
  );
  const apple = appleConfig(process.env);
  if (!(await appleAccepts(apple.external_apple_secret))) {
    console.error('FAILED: Apple refused the new client secret (expected invalid_grant). Nothing was changed.');
    process.exit(1);
  }
  await call('PATCH', '/config/auth', apple);
  const current = await call('GET', '/config/auth');
  if (current.external_apple_enabled !== true || current.external_apple_client_id !== apple.external_apple_client_id) {
    console.error('FAILED: the Apple fields did not take.');
    process.exit(1);
  }
  console.log(`Apple client secret rotated for ${APPLE_CLIENT_IDS.join(', ')}; valid for 180 days.`);
}

/** Auth error codes that prove a sign-up request was refused (captcha runs before the sign-up handler). */
export const REFUSED = new Set(['signup_disabled', 'captcha_failed']);

// Read-only until the lock is confirmed: the sign-up probe is sent only once /settings reports sign-up off, so
// Auth refuses it whatever it carries. Only the specific refusal codes count, never a 429 or 5xx.
async function verifyLock() {
  need(process.env, 'SUPABASE_PROJECT_REF', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY');
  const auth = `https://${process.env.SUPABASE_PROJECT_REF}.supabase.co/auth/v1`;
  const headers = { apikey: process.env.SUPABASE_PUBLISHABLE_KEY, 'content-type': 'application/json' };
  const settingsRes = await fetch(`${auth}/settings`, { headers });
  const settings = settingsRes.ok ? await settingsRes.json() : {};
  console.log(`GET /settings -> HTTP ${settingsRes.status}, disable_signup = ${settings.disable_signup}`);
  if (settings.disable_signup !== true) {
    console.error('FAILED: sign-up is not locked on production. No sign-up probe was sent.');
    process.exit(1);
  }
  const signup = await fetch(`${auth}/signup`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ email: `signup-probe-${Date.now()}@example.com`, password: crypto.randomUUID() }),
  });
  const { error_code: code } = await signup.json().catch(() => ({}));
  console.log(`POST /signup -> HTTP ${signup.status}, error_code = ${code}`);
  if (!REFUSED.has(code)) {
    console.error('FAILED: the sign-up probe was not refused with signup_disabled or captcha_failed.');
    process.exit(1);
  }
  console.log('Sign-up via the Auth API is rejected.');
  const buckets = await bucketDifferences(storageProject());
  for (const { id, problem } of buckets) console.error(`FAILED: Storage bucket ${id}: ${problem}.`);
  if (buckets.length > 0) process.exit(1);
  console.log('Storage buckets match tools/storage-buckets.mjs.');
}

// A throwaway P-256 key for the self-test, generated each run.
const testKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const appleEnv = {
  APPLE_SIGNIN_TEAM_ID: 'TEAM123456',
  APPLE_SIGNIN_KEY_ID: 'KEY1234567',
  APPLE_SIGNIN_P8: Buffer.from(testKey.privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
};

function appleSecretOk() {
  const now = Date.UTC(2026, 10, 30);
  const [header, payload, signature] = appleClientSecret(appleEnv, 'de.enduva.web', now).split('.');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  const signed = verify(
    'sha256',
    Buffer.from(`${header}.${payload}`),
    { key: testKey.publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  );
  return (
    signed &&
    JSON.parse(Buffer.from(header, 'base64url').toString('utf8')).kid === 'KEY1234567' &&
    claims.iss === 'TEAM123456' &&
    claims.sub === 'de.enduva.web' &&
    claims.aud === 'https://appleid.apple.com' &&
    claims.exp - claims.iat === 180 * 24 * 3600 &&
    claims.exp - claims.iat <= 15_777_000
  );
}

// Synthetic, credential-shaped values for the self-test: error output must never echo them.
const ECHOED_CODES = ['sb_secret_abc123XYZ', 'sbp_0123456789abcdef', 're_SMTPpass_42', 'leaked eyJ.secret']; // gitleaks:allow

async function selfTest() {
  const env = { TURNSTILE_SECRET: 't' };
  const desired = desiredConfig(env, (name) => `<p>${name}</p>`);
  const checks = [
    ['sign-up is locked', desired.disable_signup === true],
    ['templates are set', desired.mailer_templates_confirmation_content === '<p>confirmation</p>'],
    ['SMTP password is redacted', isSecret('smtp_pass') && desired.smtp_admin_email === 'noreply@enduva.de'],
    [
      'Google stays off without a client',
      desired.external_google_enabled === false && !('external_google_secret' in desired),
    ],
    [
      'Google on with a client',
      desiredConfig({ ...env, GOOGLE_CLIENT_ID: 'i', GOOGLE_CLIENT_SECRET: 's' }, () => '').external_google_enabled,
    ],
    ['diff of an up-to-date config is empty', Object.keys(diff({ ...desired }, desired)).length === 0],
    [
      'diff lists only changed fields',
      JSON.stringify(Object.keys(diff({ ...desired, disable_signup: false }, desired))) === '["disable_signup"]',
    ],
    ['secrets are redacted', show('security_captcha_secret', 'x') === '<redacted>'],
    [
      'ES256 in use is ok',
      signingKeysOk([
        { algorithm: 'HS256', status: 'previously_used' },
        { algorithm: 'ES256', status: 'in_use' },
      ]),
    ],
    [
      'the plain bootstrap never writes Apple',
      !Object.keys(desiredConfig({ ...env, ...appleEnv }, () => '')).some((k) => k.startsWith('external_apple')),
    ],
    [
      'the rotation sets Apple with both client IDs and the nonce check',
      (() => {
        const apple = appleConfig(appleEnv);
        return (
          apple.external_apple_enabled === true &&
          apple.external_apple_client_id === 'de.enduva.web,de.enduva.app' &&
          apple.external_apple_skip_nonce_check === false &&
          isSecret('external_apple_secret')
        );
      })(),
    ],
    [
      'an error body that echoes a submitted secret is not in the error',
      (() => {
        const echo = JSON.stringify({ message: 'bad value eyJhbGciOi.secret', error_code: 'validation_failed' });
        const { message } = managementError('PATCH', '/config/auth', 400, echo);
        return message === 'PATCH /config/auth: HTTP 400 (validation_failed)' && !message.includes('secret');
      })(),
    ],
    [
      'a credential echoed in the code field itself is printed as unknown',
      ECHOED_CODES.every(
        (code) =>
          managementError('PATCH', '/x', 500, JSON.stringify({ code })).message === 'PATCH /x: HTTP 500 (unknown)' &&
          errorCode(JSON.stringify({ error: code })) === 'unknown',
      ),
    ],
    ['a body that is no JSON gives unknown', errorCode('<html>sb_secret_x</html>') === 'unknown'],
    ['the Apple client secret is a valid ES256 JWT for the Services ID', appleSecretOk()],
    ['RS256 in use is not ok', !signingKeysOk([{ algorithm: 'RS256', status: 'in_use' }])],
    [
      'HS256 in use is not ok',
      !signingKeysOk([
        { algorithm: 'HS256', status: 'in_use' },
        { algorithm: 'ES256', status: 'standby' },
      ]),
    ],
  ];
  checks.push(['--buckets --apply calls the Storage API only, never the Management API', await bucketsOnlyOk()]);
  for (const [name, pass] of checks) console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}`);
  if (checks.some(([, pass]) => !pass)) process.exit(1);
  console.log('supabase-auth-bootstrap self-test passed.');
}

/** Runs the bucket-only apply against a stub: every request must go to the project's Storage API. */
async function bucketsOnlyOk() {
  const saved = { ref: process.env.SUPABASE_PROJECT_REF, key: process.env.SUPABASE_SECRET_KEY };
  process.env.SUPABASE_PROJECT_REF = 'selftestref';
  process.env.SUPABASE_SECRET_KEY = 'sb_secret_selftest';
  const urls = [];
  const stub = async (url, init) => {
    urls.push(String(url));
    return new Response(init?.method === 'GET' || init?.method === undefined ? '[]' : '{}', { status: 200 });
  };
  const log = console.log;
  console.log = () => {};
  try {
    await syncBuckets(true, stub);
  } finally {
    console.log = log;
    for (const [name, value] of [
      ['SUPABASE_PROJECT_REF', saved.ref],
      ['SUPABASE_SECRET_KEY', saved.key],
    ])
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  }
  return urls.length > 1 && urls.every((url) => url.startsWith('https://selftestref.supabase.co/storage/v1/'));
}

const args = process.argv.slice(2);
if (args.includes('--self-test')) await selfTest();
else if (args.includes('--buckets')) await syncBuckets(args.includes('--apply'));
else if (args.includes('--verify')) await verifyLock();
else if (args.includes('--rotate-apple')) await rotateApple();
else await bootstrap(args.includes('--apply'));
