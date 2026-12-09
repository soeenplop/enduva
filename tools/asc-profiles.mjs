// App Store provisioning profiles for the TestFlight job (.github/workflows/testflight.yml, docs/runbooks/testflight.md).
// The job signs with one Apple Distribution certificate from the Actions secrets. This script makes sure that every
// signed target has an active App Store profile for exactly that certificate and installs it, so xcodebuild can sign
// manually and never has to create a certificate (Apple's limit broke automatic signing on fresh runners).
//
// Every bundle ID in `provisioningProfiles` of the export options must already be registered as an explicit App ID
// with the capabilities its entitlements need (the owner does that in the developer portal; the script never registers
// one and fails naming what is missing). For each bundle ID it looks for a profile with the mapped name, which is
// unique per target (it contains the bundle ID). It reuses one that is active, of type IOS_APP_STORE, for that bundle
// ID, contains the certificate and is valid for at least another week. Otherwise it deletes the stale profiles of that
// name, type and bundle ID and creates a new one through the App Store Connect API (the API can't edit profiles). A
// same-name profile for another bundle ID or of another type is never touched: the script fails with its ID. It also
// checks that the profile names match TestFlight-Signing.xcconfig.
//
// Env:   ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH    the App Store Connect team API key (Admin role)
//        DIST_CERT_PEM                              path of the imported Apple Distribution certificate (PEM)
// Usage: node tools/asc-profiles.mjs <ExportOptions.plist> <TestFlight-Signing.xcconfig> [<bundle ID>=<.entitlements>...]
//        node tools/asc-profiles.mjs --self-test
// (macOS: needs plutil.) A bundle ID without an entitlements argument needs no capability.
// Nothing secret is printed: no token, key or profile content. API errors carry method, path, status and Apple's
// error code and title.
import { deepEqual, rejects } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { X509Certificate, createPrivateKey, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const API = 'https://api.appstoreconnect.apple.com/v1';
const API_ORIGIN = new URL(API).origin;
const MAX_CAPABILITY_PAGES = 100;
const PROFILE_TYPE = 'IOS_APP_STORE';
const MIN_REMAINING_MS = 7 * 24 * 3600 * 1000;
// Xcode 16+ reads the first, older tools the second; both are cheap.
const PROFILE_DIRS = [
  join(homedir(), 'Library/Developer/Xcode/UserData/Provisioning Profiles'),
  join(homedir(), 'Library/MobileDevice/Provisioning Profiles'),
];

const base64url = (value) => Buffer.from(value).toString('base64url');

/** An App Store Connect API token: ES256 JWT, valid 15 minutes (Apple allows at most 20). */
export function ascToken({ keyId, issuerId, keyPem }, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }));
  const payload = base64url(JSON.stringify({ iss: issuerId, iat, exp: iat + 900, aud: 'appstoreconnect-v1' }));
  const signature = sign('sha256', Buffer.from(`${header}.${payload}`), {
    key: createPrivateKey(keyPem),
    dsaEncoding: 'ieee-p1363',
  });
  return `${header}.${payload}.${signature.toString('base64url')}`;
}

// Entitlement keys the targets use, mapped to the App ID capability (App Store Connect `capabilityType`) they need.
// An entitlement missing here fails the run, so a new one gets mapped before it reaches a profile.
const ENTITLEMENT_CAPABILITIES = {
  'com.apple.developer.applesignin': 'APPLE_ID_AUTH',
  'com.apple.developer.healthkit': 'HEALTHKIT',
  'com.apple.developer.healthkit.background-delivery': 'HEALTHKIT',
  'com.apple.developer.healthkit.access': 'HEALTHKIT',
  'com.apple.security.application-groups': 'APP_GROUPS',
  'aps-environment': 'PUSH_NOTIFICATIONS',
};

/** The sorted capability types an entitlements dictionary needs; throws on an unmapped key. */
export function requiredCapabilities(entitlements) {
  const unknown = Object.keys(entitlements).filter((k) => !ENTITLEMENT_CAPABILITIES[k]);
  if (unknown.length)
    throw new Error(`no capability mapping for entitlements ${unknown.join(', ')} (asc-profiles.mjs)`);
  return [...new Set(Object.keys(entitlements).map((k) => ENTITLEMENT_CAPABILITIES[k]))].sort();
}

/**
 * Splits same-name profiles into the stale ones of our type and bundle ID (safe to delete) and foreign ones (another
 * bundle ID or type), which the caller must not touch.
 */
export function partitionNamed(profiles, bundleIdId) {
  const ours = (p) => p.attributes.profileType === PROFILE_TYPE && p.relationships?.bundleId?.data?.id === bundleIdId;
  return { stale: profiles.filter(ours), foreign: profiles.filter((p) => !ours(p)) };
}

/** Profile names from the xcconfig's `ENDUVA_APPSTORE_PROFILE_<target> = <name>` lines. */
export function xcconfigProfileNames(text) {
  return [...text.matchAll(/^ENDUVA_APPSTORE_PROFILE_\w+\s*=\s*(.+?)\s*$/gm)].map((m) => m[1]).sort();
}

/** A message if the two files name different profiles, else null. */
export function namesMismatch(profileMap, xcconfigNames) {
  const plistNames = Object.values(profileMap).sort();
  if (plistNames.length === 0) return 'the export options map no bundle ID to a profile';
  if (JSON.stringify(plistNames) !== JSON.stringify(xcconfigNames)) {
    return `profile names differ: export options ${JSON.stringify(plistNames)}, xcconfig ${JSON.stringify(xcconfigNames)}`;
  }
  return null;
}

/** The ID of the certificate in `certificates` (API resources) whose DER equals `pem`'s, or undefined. */
export function matchCertificate(certificates, pem) {
  const wanted = new X509Certificate(pem).fingerprint256;
  return certificates.find((c) => {
    try {
      return new X509Certificate(Buffer.from(c.attributes.certificateContent, 'base64')).fingerprint256 === wanted;
    } catch {
      return false;
    }
  })?.id;
}

/** The first of `profiles` (API resources, with relationships) that can be reused, or undefined. */
export function usableProfile(profiles, { bundleIdId, certificateId, now = Date.now() }) {
  return profiles.find(
    (p) =>
      p.attributes.profileType === PROFILE_TYPE &&
      p.attributes.profileState === 'ACTIVE' &&
      Date.parse(p.attributes.expirationDate) - now > MIN_REMAINING_MS &&
      p.relationships?.bundleId?.data?.id === bundleIdId &&
      (p.relationships?.certificates?.data ?? []).some((c) => c.id === certificateId),
  );
}

const readPlist = (path) =>
  JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path], { encoding: 'utf8' }));

async function enabledCapabilities(call, bundleIdId) {
  let url = new URL(`${API}/bundleIds/${encodeURIComponent(bundleIdId)}/bundleIdCapabilities`);
  const capabilities = new Set();

  for (let page = 0; page < MAX_CAPABILITY_PAGES; page++) {
    if (url.origin !== API_ORIGIN || url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('Unexpected App Store Connect capability pagination URL');
    }
    const { data, links } = await call('GET', url);
    for (const capability of data) capabilities.add(capability.attributes.capabilityType);
    if (links?.next == null) return capabilities;
    url = new URL(links.next, url);
  }

  throw new Error(`App Store Connect capability pagination exceeded ${MAX_CAPABILITY_PAGES} pages`);
}

async function main([plistPath, xcconfigPath, ...entitlementArgs]) {
  if (!plistPath || !xcconfigPath) {
    throw new Error('Usage: asc-profiles.mjs <ExportOptions.plist> <xcconfig> [<bundle ID>=<.entitlements>...]');
  }
  for (const name of ['ASC_KEY_ID', 'ASC_ISSUER_ID', 'ASC_KEY_PATH', 'DIST_CERT_PEM']) {
    if (!process.env[name]) throw new Error(`${name} is not set`);
  }
  const profileMap = readPlist(plistPath).provisioningProfiles ?? {};
  const mismatch = namesMismatch(profileMap, xcconfigProfileNames(readFileSync(xcconfigPath, 'utf8')));
  if (mismatch) throw new Error(mismatch);
  const capabilities = {};
  for (const arg of entitlementArgs) {
    const [identifier, path] = arg.split('=');
    if (!path || !profileMap[identifier])
      throw new Error(`${arg}: expected <bundle ID from the export options>=<path>`);
    capabilities[identifier] = requiredCapabilities(readPlist(path));
  }

  const token = ascToken({
    keyId: process.env.ASC_KEY_ID,
    issuerId: process.env.ASC_ISSUER_ID,
    keyPem: readFileSync(process.env.ASC_KEY_PATH, 'utf8'),
  });
  async function call(method, path, body) {
    const url = path instanceof URL ? path : new URL(`${API}${path}`);
    const res = await fetch(url, {
      redirect: 'error',
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (!res.ok) {
      const errors = (await res.json().catch(() => ({}))).errors ?? [];
      const detail = errors.map((e) => `${e.code}: ${e.title}`).join('; ');
      throw new Error(`${method} ${url.pathname}: HTTP ${res.status} ${detail}`);
    }
    return res.status === 204 ? null : res.json();
  }

  const certs = await call('GET', '/certificates?filter[certificateType]=DISTRIBUTION,IOS_DISTRIBUTION&limit=200');
  const certificateId = matchCertificate(certs.data, readFileSync(process.env.DIST_CERT_PEM, 'utf8'));
  if (!certificateId) {
    throw new Error(
      'The certificate in APPLE_DIST_CERT_P12_BASE64 is not an Apple Distribution certificate of this team ' +
        '(revoked, expired or another team). Create a new one (runbook) and replace both secrets.',
    );
  }
  console.log(`Apple Distribution certificate found (${certificateId}).`);

  for (const dir of PROFILE_DIRS) mkdirSync(dir, { recursive: true });
  for (const [identifier, name] of Object.entries(profileMap)) {
    const q = encodeURIComponent(identifier);
    const found = await call('GET', `/bundleIds?filter[identifier]=${q}&limit=200`);
    const bundleIdId = found.data.find((b) => b.attributes.identifier === identifier)?.id;
    const needed = capabilities[identifier] ?? [];
    if (!bundleIdId) {
      throw new Error(
        `App ID ${identifier} is not registered. Register it in the developer portal as an explicit App ID` +
          `${needed.length ? ` with ${needed.join(', ')}` : ''} (docs/runbooks/testflight.md), then run again.`,
      );
    }
    if (needed.length) {
      const have = await enabledCapabilities(call, bundleIdId);
      const missing = needed.filter((c) => !have.has(c));
      if (missing.length) {
        throw new Error(
          `App ID ${identifier} lacks the capabilities ${missing.join(', ')} that its entitlements need. Enable them ` +
            'in the developer portal (docs/runbooks/testflight.md), then run again.',
        );
      }
    }

    const existing = await call(
      'GET',
      `/profiles?filter[name]=${encodeURIComponent(name)}&include=bundleId,certificates&limit[certificates]=50&limit=200`,
    );
    const named = existing.data.filter((p) => p.attributes.name === name);
    const { stale, foreign } = partitionNamed(named, bundleIdId);
    if (foreign.length) {
      throw new Error(
        `Profile name "${name}" is taken by ${foreign.map((p) => p.id).join(', ')}, which is not an ${PROFILE_TYPE} ` +
          `profile for ${identifier}. Rename or delete it in the developer portal, then run again.`,
      );
    }
    let profile = usableProfile(stale, { bundleIdId, certificateId });
    if (profile) {
      console.log(`${identifier}: reusing profile "${name}" (expires ${profile.attributes.expirationDate}).`);
    } else {
      // Only our own stale profiles: same unique name, IOS_APP_STORE, this bundle ID (old certificate, expired, invalid).
      for (const p of stale) await call('DELETE', `/profiles/${p.id}`);
      const created = await call('POST', '/profiles', {
        data: {
          type: 'profiles',
          attributes: { name, profileType: PROFILE_TYPE },
          relationships: {
            bundleId: { data: { type: 'bundleIds', id: bundleIdId } },
            certificates: { data: [{ type: 'certificates', id: certificateId }] },
          },
        },
      });
      profile = created.data;
      console.log(`${identifier}: created profile "${name}" (replaced ${stale.length}).`);
    }
    const content = Buffer.from(profile.attributes.profileContent, 'base64');
    for (const dir of PROFILE_DIRS) writeFileSync(join(dir, `${profile.attributes.uuid}.mobileprovision`), content);
  }
}

async function selfTest() {
  const assert = (ok, what) => {
    if (!ok) throw new Error(`self-test failed: ${what}`);
  };
  const xc = 'A = 1\nENDUVA_APPSTORE_PROFILE_Enduva = P app\nENDUVA_APPSTORE_PROFILE_EnduvaWatch = P watch  \n';
  assert(JSON.stringify(xcconfigProfileNames(xc)) === '["P app","P watch"]', 'xcconfig names');
  assert(namesMismatch({ 'a.b': 'P watch', a: 'P app' }, ['P app', 'P watch']) === null, 'names match');
  assert(namesMismatch({ a: 'P app' }, ['P app', 'P watch']) !== null, 'missing name');
  assert(namesMismatch({}, []) !== null, 'empty map');

  const now = Date.parse('2026-12-01T00:00:00Z');
  const p = (id, over = {}) => ({
    id,
    attributes: { profileType: PROFILE_TYPE, profileState: 'ACTIVE', expirationDate: '2027-06-01T00:00:00Z', ...over },
    relationships: { bundleId: { data: { id: 'B1' } }, certificates: { data: [{ id: 'C0' }, { id: 'C1' }] } },
  });
  const want = { bundleIdId: 'B1', certificateId: 'C1', now };
  assert(usableProfile([p('ok')], want)?.id === 'ok', 'reuses a valid profile');
  assert(!usableProfile([p('x', { profileState: 'INVALID' })], want), 'skips invalid');
  assert(!usableProfile([p('x', { profileType: 'IOS_APP_DEVELOPMENT' })], want), 'skips development');
  assert(!usableProfile([p('x', { expirationDate: '2026-12-03T00:00:00Z' })], want), 'skips nearly expired');
  assert(!usableProfile([p('x')], { ...want, certificateId: 'C9' }), 'skips other certificate');
  assert(!usableProfile([p('x')], { ...want, bundleIdId: 'B2' }), 'skips other bundle ID');
  assert(usableProfile([p('bad', { profileState: 'INVALID' }), p('ok')], want)?.id === 'ok', 'picks the usable one');

  const other = p('other');
  other.relationships.bundleId.data.id = 'B2';
  const parts = partitionNamed([p('mine'), other, p('dev', { profileType: 'IOS_APP_DEVELOPMENT' })], 'B1');
  assert(JSON.stringify(parts.stale.map((x) => x.id)) === '["mine"]', 'only our type and bundle ID are stale');
  assert(JSON.stringify(parts.foreign.map((x) => x.id)) === '["other","dev"]', 'other bundle ID or type is foreign');

  const app = {
    'com.apple.developer.applesignin': ['Default'],
    'com.apple.developer.healthkit': true,
    'com.apple.developer.healthkit.background-delivery': true,
  };
  assert(JSON.stringify(requiredCapabilities(app)) === '["APPLE_ID_AUTH","HEALTHKIT"]', 'app capabilities');
  assert(requiredCapabilities({}).length === 0, 'no entitlements');
  let threw = false;
  try {
    requiredCapabilities({ 'com.apple.developer.unknown': true });
  } catch {
    threw = true;
  }
  assert(threw, 'unmapped entitlement fails');
  const firstUrl = `${API}/bundleIds/B1/bundleIdCapabilities`;
  const secondUrl = `${firstUrl}?cursor=second`;
  const thirdUrl = `${firstUrl}?cursor=third`;
  const capability = (capabilityType) => ({ attributes: { capabilityType } });
  const pages = new Map([
    [firstUrl, { data: [capability('APPLE_ID_AUTH')], links: { next: secondUrl } }],
    [secondUrl, { data: [capability('HEALTHKIT')], links: { next: '?cursor=third' } }],
    [thirdUrl, { data: [capability('APP_GROUPS')] }],
  ]);
  const requests = [];
  const enabled = await enabledCapabilities(async (method, url) => {
    requests.push([method, url.href]);
    return pages.get(url.href);
  }, 'B1');
  deepEqual([...enabled], ['APPLE_ID_AUTH', 'HEALTHKIT', 'APP_GROUPS']);
  deepEqual(
    requests,
    [firstUrl, secondUrl, thirdUrl].map((url) => ['GET', url]),
  );

  const unsafeRequests = [];
  await rejects(
    enabledCapabilities(async (_method, url) => {
      unsafeRequests.push(url.href);
      return { data: [], links: { next: '//example.invalid/capabilities' } };
    }, 'B1'),
    /Unexpected App Store Connect capability pagination URL/,
  );
  deepEqual(unsafeRequests, [firstUrl]);

  let pageCount = 0;
  await rejects(
    enabledCapabilities(async () => {
      pageCount++;
      return { data: [], links: { next: firstUrl } };
    }, 'B1'),
    /pagination exceeded 100 pages/,
  );
  deepEqual(pageCount, 100);

  console.log('asc-profiles self-test passed.');
}

if (process.argv[2] === '--self-test') await selfTest();
else await main(process.argv.slice(2));
