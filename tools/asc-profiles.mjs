// App Store provisioning profiles for the TestFlight job (.github/workflows/testflight.yml, docs/runbooks/testflight.md).
// The job signs with one Apple Distribution certificate from the Actions secrets. This script makes sure that every
// signed target has an active App Store profile for exactly that certificate and installs it, so xcodebuild can sign
// manually and never has to create a certificate (Apple's limit broke automatic signing on fresh runners).
//
// For each bundle ID in `provisioningProfiles` of the export options it looks for a profile with the mapped name. It
// reuses one that is active, of type IOS_APP_STORE, for that bundle ID, contains the certificate and is valid for at
// least another week. Otherwise it deletes the profiles with that name and creates a new one through the App Store
// Connect API (the API can't edit profiles). A bundle ID that isn't registered yet is registered without
// capabilities; a target with entitlements then needs them enabled in the developer portal (the job fails at
// signing and says which). It also checks that the profile names match TestFlight-Signing.xcconfig.
//
// Env:   ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH    the App Store Connect team API key (Admin or App Manager role)
//        DIST_CERT_PEM                              path of the imported Apple Distribution certificate (PEM)
// Usage: node tools/asc-profiles.mjs <ExportOptions.plist> <TestFlight-Signing.xcconfig>   (macOS: needs plutil)
//        node tools/asc-profiles.mjs --self-test
// Nothing secret is printed: no token, key or profile content. API errors carry method, path, status and Apple's
// error code and title.
import { execFileSync } from 'node:child_process';
import { X509Certificate, createPrivateKey, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const API = 'https://api.appstoreconnect.apple.com/v1';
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

async function main([plistPath, xcconfigPath]) {
  if (!plistPath || !xcconfigPath) throw new Error('Usage: asc-profiles.mjs <ExportOptions.plist> <xcconfig>');
  for (const name of ['ASC_KEY_ID', 'ASC_ISSUER_ID', 'ASC_KEY_PATH', 'DIST_CERT_PEM']) {
    if (!process.env[name]) throw new Error(`${name} is not set`);
  }
  const options = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plistPath], { encoding: 'utf8' }));
  const profileMap = options.provisioningProfiles ?? {};
  const mismatch = namesMismatch(profileMap, xcconfigProfileNames(readFileSync(xcconfigPath, 'utf8')));
  if (mismatch) throw new Error(mismatch);

  const token = ascToken({
    keyId: process.env.ASC_KEY_ID,
    issuerId: process.env.ASC_ISSUER_ID,
    keyPem: readFileSync(process.env.ASC_KEY_PATH, 'utf8'),
  });
  async function call(method, path, body) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    if (!res.ok) {
      const errors = (await res.json().catch(() => ({}))).errors ?? [];
      const detail = errors.map((e) => `${e.code}: ${e.title}`).join('; ');
      throw new Error(`${method} ${path.split('?')[0]}: HTTP ${res.status} ${detail}`);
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
    let bundleIdId = found.data.find((b) => b.attributes.identifier === identifier)?.id;
    if (!bundleIdId) {
      const created = await call('POST', '/bundleIds', {
        data: { type: 'bundleIds', attributes: { identifier, name: identifier.replaceAll('.', ' '), platform: 'IOS' } },
      });
      bundleIdId = created.data.id;
      console.log(
        `::warning::Registered bundle ID ${identifier} without capabilities. Enable any it needs in the portal.`,
      );
    }

    const existing = await call(
      'GET',
      `/profiles?filter[name]=${encodeURIComponent(name)}&include=bundleId,certificates&limit[certificates]=50&limit=200`,
    );
    const named = existing.data.filter((p) => p.attributes.name === name);
    let profile = usableProfile(named, { bundleIdId, certificateId });
    if (profile) {
      console.log(`${identifier}: reusing profile "${name}" (expires ${profile.attributes.expirationDate}).`);
    } else {
      for (const p of named) await call('DELETE', `/profiles/${p.id}`);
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
      console.log(`${identifier}: created profile "${name}" (replaced ${named.length}).`);
    }
    const content = Buffer.from(profile.attributes.profileContent, 'base64');
    for (const dir of PROFILE_DIRS) writeFileSync(join(dir, `${profile.attributes.uuid}.mobileprovision`), content);
  }
}

function selfTest() {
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
  console.log('asc-profiles self-test passed.');
}

if (process.argv[2] === '--self-test') selfTest();
else await main(process.argv.slice(2));
