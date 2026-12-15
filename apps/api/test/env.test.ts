import { describe, expect, it } from 'vitest';

import { InvalidEnvError, loadEnv, loadReplayEnv, loadWorkerEnv } from '../src/config/env.js';

const url = 'postgresql://enduva_api_login:s3cret-pw@127.0.0.1:54329/postgres';
const issuer = 'http://127.0.0.1:54321/auth/v1';

describe('loadEnv', () => {
  it('applies the defaults', () => {
    expect(loadEnv({ AUTH_ISSUER: issuer, DATABASE_URL: url })).toEqual({
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      PORT: 3000,
      LOG_LEVEL: 'info',
      DATABASE_URL: url,
      DATABASE_POOL_MAX: 10,
      AUTH_ISSUER: issuer,
      AUTH_JWT_ALGORITHM: 'ES256',
      DATABASE_CONNECT_TIMEOUT_MS: 5000,
      TRUST_PROXY: [],
      THROTTLE_LIMIT: 100,
      THROTTLE_TTL_SECONDS: 60,
      APPLE_AUTH_URL: 'https://appleid.apple.com',
      APPLE_IOS_CLIENT_ID: 'de.enduva.app',
      APPLE_WEB_CLIENT_ID: 'de.enduva.web',
      APPLE_WEB_REDIRECT_URI: 'https://app.enduva.de/auth/apple',
      CONTACT_TO: 'hello@binda.one',
      CONTACT_FROM: 'Enduva <noreply@enduva.de>',
      CONTACT_ORIGINS: ['https://enduva.de'],
      AI_DAILY_QUOTA: 20,
      HEVY_API_URL: 'https://api.hevyapp.com',
      API_PUBLIC_URL: 'https://api.enduva.de',
    });
  });

  it('takes the contact form secrets together and exact origins only, without echoing the secrets', () => {
    const base = { AUTH_ISSUER: issuer, DATABASE_URL: url };
    expect(() => loadEnv({ ...base, TURNSTILE_SECRET: 's3cret-turnstile' })).toThrow(
      'RESEND_API_KEY: must be set together with TURNSTILE_SECRET',
    );
    expect(() => loadEnv({ ...base, TURNSTILE_SECRET: 's3cret-turnstile' })).not.toThrow(/s3cret-turnstile/);
    expect(loadEnv({ ...base, TURNSTILE_SECRET: 't', RESEND_API_KEY: 'r' })).toMatchObject({
      TURNSTILE_SECRET: 't',
      RESEND_API_KEY: 'r',
    });
    expect(loadEnv({ ...base, CONTACT_ORIGINS: 'https://enduva.de, http://127.0.0.1:3002' }).CONTACT_ORIGINS).toEqual([
      'https://enduva.de',
      'http://127.0.0.1:3002',
    ]);
    expect(() => loadEnv({ ...base, CONTACT_ORIGINS: 'https://enduva.de/' })).toThrow('CONTACT_ORIGINS: must be');
    expect(() => loadEnv({ ...base, CONTACT_TO: 'nobody' })).toThrow('CONTACT_TO');
  });

  it('coerces numbers', () => {
    expect(loadEnv({ AUTH_ISSUER: issuer, DATABASE_URL: url, PORT: '8080', THROTTLE_LIMIT: '5' })).toMatchObject({
      PORT: 8080,
      THROTTLE_LIMIT: 5,
    });
  });

  it('reads trusted proxies as a list of addresses, CIDRs and named ranges', () => {
    expect(
      loadEnv({
        AUTH_ISSUER: issuer,
        DATABASE_URL: url,
        TRUST_PROXY: ' 10.0.1.5, 172.16.0.0/12,fd00::/8 ,uniquelocal,',
      }),
    ).toMatchObject({
      TRUST_PROXY: ['10.0.1.5', '172.16.0.0/12', 'fd00::/8', 'uniquelocal'],
    });
    expect(loadEnv({ AUTH_ISSUER: issuer, DATABASE_URL: url, TRUST_PROXY: '' })).toMatchObject({ TRUST_PROXY: [] });
  });

  it('reads the cutover guard AUTH_USERS_CREATED_AFTER as epoch ms, empty or missing as none', () => {
    const at = (value?: string) =>
      loadEnv({
        AUTH_ISSUER: issuer,
        DATABASE_URL: url,
        ...(value === undefined ? {} : { AUTH_USERS_CREATED_AFTER: value }),
      }).AUTH_USERS_CREATED_AFTER;
    expect(at('2026-12-20T10:00:00Z')).toBe(Date.parse('2026-12-20T10:00:00Z'));
    expect(at('2026-12-20T11:00:00+01:00')).toBe(Date.parse('2026-12-20T10:00:00Z'));
    expect(at('')).toBeUndefined();
    expect(at()).toBeUndefined();
    expect(() => at('yesterday')).toThrow('AUTH_USERS_CREATED_AFTER');
  });

  it('turns error tracking off for an empty or missing GLITCHTIP_DSN', () => {
    expect(loadEnv({ AUTH_ISSUER: issuer, DATABASE_URL: url, GLITCHTIP_DSN: '' }).GLITCHTIP_DSN).toBeUndefined();
    expect(loadEnv({ AUTH_ISSUER: issuer, DATABASE_URL: url }).GLITCHTIP_DSN).toBeUndefined();
    const dsn = 'https://key@errors.enduva.de/1';
    expect(loadEnv({ AUTH_ISSUER: issuer, DATABASE_URL: url, GLITCHTIP_DSN: dsn })).toMatchObject({
      GLITCHTIP_DSN: dsn,
    });
  });

  it('keeps an explicit PORT=0 for an ephemeral port', () => {
    expect(loadEnv({ AUTH_ISSUER: issuer, DATABASE_URL: url, PORT: '0' })).toMatchObject({ PORT: 0 });
  });

  it('refuses a missing DATABASE_URL or AUTH_ISSUER', () => {
    expect(() => loadEnv({ AUTH_ISSUER: issuer })).toThrow(
      new InvalidEnvError('Invalid environment:\n  DATABASE_URL: is required'),
    );
    expect(() => loadEnv({ DATABASE_URL: url })).toThrow(
      new InvalidEnvError('Invalid environment:\n  AUTH_ISSUER: is required'),
    );
  });

  it('accepts a hosted https issuer', () => {
    const hosted = 'https://abcdefghijklmnop.supabase.co/auth/v1';
    expect(loadEnv({ AUTH_ISSUER: hosted, DATABASE_URL: url })).toMatchObject({ AUTH_ISSUER: hosted });
  });

  it.each([
    ['PORT', ''],
    ['PORT', '   '],
    ['PORT', ' 8080'],
    ['PORT', '-1'],
    ['PORT', '80.5'],
    ['PORT', 'http'],
    ['PORT', '70000'],
    ['NODE_ENV', 'staging'],
    ['HOST', ''],
    ['LOG_LEVEL', 'verbose'],
    ['TRUST_PROXY', 'true'],
    ['TRUST_PROXY', '1'],
    ['TRUST_PROXY', '0.0.0.0/0'],
    ['TRUST_PROXY', '10.0.0.0/33'],
    ['TRUST_PROXY', '10.0.0.0/8/1'],
    ['TRUST_PROXY', '10.0.0.0/255.0.0.0'],
    ['TRUST_PROXY', 'traefik'],
    ['THROTTLE_LIMIT', '-1'],
    ['THROTTLE_TTL_SECONDS', '0'],
    ['DATABASE_POOL_MAX', '0'],
    ['DATABASE_CONNECT_TIMEOUT_MS', '0'],
    ['DATABASE_URL', 'mysql://enduva_api_login@localhost/db'],
    ['DATABASE_URL', 'not a url'],
    ['AUTH_ISSUER', 'http://abcdefghijklmnop.supabase.co/auth/v1'],
    ['AUTH_ISSUER', 'https://abcdefghijklmnop.supabase.co/auth/v1/'],
    ['AUTH_ISSUER', 'https://ABCDEFGHIJKLMNOP.supabase.co/auth/v1'],
    ['AUTH_ISSUER', 'https://abcdefghijklmnop.supabase.co:443/auth/v1'],
    ['AUTH_ISSUER', 'https://abcdefghijklmnop.supabase.co/auth/v1?x=1'],
    ['AUTH_ISSUER', 'https://abcdefghijklmnop.supabase.co/auth/v1?'],
    ['AUTH_ISSUER', 'https://abcdefghijklmnop.supabase.co/auth/v1#'],
    ['AUTH_ISSUER', 'https://user:pw@abcdefghijklmnop.supabase.co/auth/v1'],
    ['AUTH_ISSUER', 'not a url'],
    ['AUTH_JWT_ALGORITHM', 'HS256'],
    ['AUTH_JWT_ALGORITHM', 'none'],
    ['GLITCHTIP_DSN', 'not a url'],
  ])('refuses %s=%s', (name, value) => {
    expect(() => loadEnv({ AUTH_ISSUER: issuer, DATABASE_URL: url, [name]: value })).toThrow(
      new RegExp(`^Invalid environment:\\n  ${name}: `),
    );
  });

  it.each(['postgres', 'service_role', 'enduva_worker_login', 'enduva_api_login_x'])(
    'refuses to connect as %s',
    (user) => {
      const other = url.replace('enduva_api_login', user);
      expect(() => loadEnv({ AUTH_ISSUER: issuer, DATABASE_URL: other })).toThrow(
        'DATABASE_URL: must connect as enduva_api_login',
      );
    },
  );

  it.each([
    ['a user parameter', `${url}?user=postgres`],
    ['a user parameter after TLS settings', `${url}?sslmode=require&user=service_role`],
    ['session options', `${url}?options=-c%20role%3Dpostgres`],
    ['a host override', `${url}?host=10.0.0.9`],
    ['a malformed escape in the user name', url.replace('enduva_api_login', 'enduva_api_login.%E0%A4%A')],
  ])('refuses a DATABASE_URL with %s, without echoing it', (_case, value) => {
    expect(() => loadEnv({ AUTH_ISSUER: issuer, DATABASE_URL: value })).toThrow(
      'DATABASE_URL: must connect as enduva_api_login',
    );
    expect(() => loadEnv({ AUTH_ISSUER: issuer, DATABASE_URL: value })).not.toThrow(/s3cret-pw|10\.0\.0\.9/);
  });

  it('accepts TLS settings', () => {
    const tls = `${url}?sslmode=verify-full&sslrootcert=/etc/ssl/supabase.crt`;
    expect(loadEnv({ AUTH_ISSUER: issuer, DATABASE_URL: tls }).DATABASE_URL).toBe(tls);
  });

  it('accepts the direct login without a pooler tenant', () => {
    const direct = 'postgresql://enduva_api_login:pw@127.0.0.1:54322/postgres';
    expect(loadEnv({ AUTH_ISSUER: issuer, DATABASE_URL: direct }).DATABASE_URL).toBe(direct);
  });

  it('lists every offending variable but never a value', () => {
    let error: unknown;
    try {
      loadEnv({ DATABASE_URL: 'postgresql://postgres:s3cret-pw@127.0.0.1:54322/postgres', PORT: 's3cret-port' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(InvalidEnvError);
    const { message } = error as Error;
    expect(message).toContain('DATABASE_URL');
    expect(message).toContain('PORT');
    expect(message).not.toContain('s3cret');
  });
});

describe('loadWorkerEnv', () => {
  const workerUrl = 'postgresql://enduva_worker_login:s3cret-pw@127.0.0.1:54329/postgres';
  const auth = { SUPABASE_URL: 'https://abc.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_s3cret-key' };

  it('applies the defaults', () => {
    expect(loadWorkerEnv({ DATABASE_URL: workerUrl, ...auth })).toEqual({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      DATABASE_URL: workerUrl,
      DATABASE_POOL_MAX: 5,
      APPLE_AUTH_URL: 'https://appleid.apple.com',
      HEVY_API_URL: 'https://api.hevyapp.com',
      AI_DAILY_QUOTA: 20,
      ...auth,
    });
  });

  it('takes the Apple key, its IDs and the token key together or not at all, without echoing them', () => {
    const apple = {
      APPLE_SIGNIN_TEAM_ID: 'TEAM123456',
      APPLE_SIGNIN_KEY_ID: 'KEY1234567',
      APPLE_SIGNIN_P8: 's3cret-p8',
      APPLE_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
    };
    const env = loadWorkerEnv({ DATABASE_URL: workerUrl, ...apple });
    expect(env.APPLE_TOKEN_ENCRYPTION_KEY).toEqual(Buffer.alloc(32, 1));
    const { APPLE_TOKEN_ENCRYPTION_KEY: _key, ...partial } = apple;
    expect(() => loadWorkerEnv({ DATABASE_URL: workerUrl, ...partial })).toThrow(
      'APPLE_SIGNIN_P8: must be set together',
    );
    expect(() => loadWorkerEnv({ DATABASE_URL: workerUrl, ...partial })).not.toThrow(/s3cret-p8/);
    expect(() => loadWorkerEnv({ DATABASE_URL: workerUrl, ...apple, APPLE_TOKEN_ENCRYPTION_KEY: 'c2hvcnQ=' })).toThrow(
      'APPLE_TOKEN_ENCRYPTION_KEY: must be 32 bytes',
    );
    expect(() => loadWorkerEnv({ DATABASE_URL: workerUrl, ...apple, APPLE_SIGNIN_TEAM_ID: 'x' })).toThrow(
      'APPLE_SIGNIN_TEAM_ID: must be a 10-character Apple ID',
    );
  });

  it('refuses any login but the worker login, without echoing the value', () => {
    expect(() => loadWorkerEnv({ DATABASE_URL: url, ...auth })).toThrow(
      'DATABASE_URL: must connect as enduva_worker_login',
    );
    expect(() => loadWorkerEnv({ DATABASE_URL: url, ...auth })).not.toThrow(/s3cret-pw/);
  });

  it('takes the Supabase URL and secret key together or not at all, without echoing the key', () => {
    expect(loadWorkerEnv({ DATABASE_URL: workerUrl })).not.toHaveProperty('SUPABASE_URL');
    expect(() => loadWorkerEnv({ DATABASE_URL: workerUrl, SUPABASE_URL: auth.SUPABASE_URL })).toThrow(
      'SUPABASE_SECRET_KEY: must be set together with SUPABASE_URL',
    );
    const plainHttp = { ...auth, SUPABASE_URL: 'http://abc.supabase.co' };
    expect(() => loadWorkerEnv({ DATABASE_URL: workerUrl, ...plainHttp })).toThrow('SUPABASE_URL: must be');
    expect(() => loadWorkerEnv({ DATABASE_URL: workerUrl, ...plainHttp })).not.toThrow(/s3cret-key/);
    // The issuer is no project URL: the Admin API path would be appended to it twice.
    const issuer = { ...auth, SUPABASE_URL: 'https://abc.supabase.co/auth/v1' };
    expect(() => loadWorkerEnv({ DATABASE_URL: workerUrl, ...issuer })).toThrow('SUPABASE_URL: must be');
  });
});

describe('loadReplayEnv', () => {
  const env = {
    API_DATABASE_URL: url,
    WORKER_DATABASE_URL: 'postgresql://enduva_worker_login:s3cret-pw@127.0.0.1:54322/postgres',
    SUPABASE_URL: 'https://abc.supabase.co',
    SUPABASE_SECRET_KEY: 'sb_secret_s3cret-key',
  };

  it('needs both logins and Supabase, without echoing a value', () => {
    expect(loadReplayEnv(env)).toMatchObject(env);
    for (const name of Object.keys(env)) {
      const { [name as keyof typeof env]: _missing, ...rest } = env;
      expect(() => loadReplayEnv(rest)).toThrow(`${name}: is required`);
    }
    const swapped = { ...env, API_DATABASE_URL: env.WORKER_DATABASE_URL };
    expect(() => loadReplayEnv(swapped)).toThrow('API_DATABASE_URL: must connect as enduva_api_login');
    expect(() => loadReplayEnv(swapped)).not.toThrow(/s3cret/);
  });
});
