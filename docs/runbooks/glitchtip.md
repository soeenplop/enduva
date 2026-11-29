# GlitchTip (error tracking)

Roadmap 0.12e. Self-hosted [GlitchTip](https://glitchtip.com) at `https://errors.enduva.de`, its own Dokploy
compose service ([`deploy/glitchtip/compose.yaml`](../../deploy/glitchtip/compose.yaml)): GlitchTip `web` and
`worker`, a one-shot `migrate`, and its own Postgres and Valkey. API, worker and web send errors with the Sentry
SDKs and the shared privacy scrubber ([`packages/error-tracking`](../../packages/error-tracking)). Without a DSN
they send nothing, so this setup can happen any time after the merge.

What the stack enforces on its own: open registration off after the first (operator) account, also for social
login; only superusers create organizations; events, files and release metadata deleted after 30 days, no cold storage;
server-side PII scrubbing for every project (sensitive keys, card numbers, private keys, emails) behind the SDK
scrubber; logs, uptime, MCP, Django admin and OpenAPI off.

**Client IPs:** GlitchTip fills `user.ip_address` from `X-Forwarded-For` at ingest, whatever the SDK sends. With
**Scrub IP addresses** on (the project default) it stores only the /24 (`203.0.113.7` → `203.0.113.0`), like our
logs. Removing the header at the ingress so no IP is stored at all is #179.

## One-time setup (owner or lead)

Agents don't do this; the lead does it once after the merge.

1. **DNS:** `errors.enduva.de` points to the Dokploy server (06-deployment, it may already exist).
2. **Dokploy:** project `enduva` → **Create service → Compose**, name `glitchtip`, type **Docker Compose**, source
   **Raw**: paste [`deploy/glitchtip/compose.yaml`](../../deploy/glitchtip/compose.yaml) as it is on `main`.
   Autodeploy off. To upgrade later, change the pinned digests in a PR and paste the merged file again.
3. **Environment** tab (values never go into the repo):

   | Variable | Value |
   | --- | --- |
   | `GLITCHTIP_SECRET_KEY` | 64 random hex characters (`openssl rand -hex 32`) |
   | `GLITCHTIP_DB_PASSWORD` | 32+ random characters, URL-safe (letters and digits) |
   | `GLITCHTIP_EMAIL_URL` | `smtp+ssl://resend:<api key>@smtp.resend.com:465`, with the app's sending-only Resend key (`RESEND_API_KEY`, owner decision 2026-11-29); sender is `noreply@enduva.de` |

4. **Deploy without a domain.** GlitchTip lets anyone sign up while it has no user, whatever
   `ENABLE_USER_REGISTRATION` says, so the instance stays unreachable from outside until the operator exists.
   Leave the **Domains** tab empty and deploy. Wait until `migrate` has exited with 0 and `web`, `worker`,
   `postgres` and `valkey` run.
5. **Operator account** (the only account), still without a domain: in the `web` container's terminal in Dokploy
   run `./manage.py createsuperuser --noinput --email <operator email>`. This creates the account without a usable
   password, so no password passes through whoever runs the command; the operator sets it after step 5 with
   **Forgot password** on `https://errors.enduva.de` (this also proves that mail works). Then check, in the same terminal, that registration is closed:
   `python -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8000/api/settings/').read())"`
   must show `"enableUserRegistration": false`. Only then: **Domains** tab, service `web`, host
   `errors.enduva.de`, port `8000`, HTTPS with Let's Encrypt, and redeploy. Check
   `https://errors.enduva.de/api/settings/` once more and that the sign-up page refuses.
6. **2FA:** sign in, **Profile → Security**, add an authenticator app (TOTP), store the recovery codes in the
   password manager. Every further operator account (created by the operator only, never by sign-up) does the
   same before getting access.
7. **Organization and projects:** create the organization `enduva`, then the projects `api` and `worker`
   (platform Node.js), `web` (React), `landing` (browser JavaScript, SDK in #173) and `ios` (Apple iOS, SDK in
   #172). In every project's settings check that **Scrub IP addresses** is on. Alerts: projects start without
   one, so add an issue alert per project that emails the operator (**Settings → Alerts**, or
   `POST /api/0/projects/enduva/<project>/alerts/` with an auth token).
8. **DSNs:** each project's **Settings → Client Keys (DSN)**. In the `production` compose service's
   **Environment** tab set `API_GLITCHTIP_DSN`, `WORKER_GLITCHTIP_DSN` and `WEB_GLITCHTIP_DSN` (see the
   [deploy runbook](deploy.md)). The next deploy from `main` picks them up; empty values keep error tracking off.
9. **Backups (30 days):** **Settings → S3 Destinations**: add the encrypted backup bucket (the same as for the
   nightly dumps, 06-deployment → Backups). As of 2026-11-29 no destination exists yet (owner decision pending),
   so GlitchTip has no backup; events expire after 30 days anyway. In the `glitchtip` compose service → **Backups**: service `postgres`,
   type PostgreSQL, database `glitchtip`, user `glitchtip`, password `GLITCHTIP_DB_PASSWORD`, daily (e.g.
   `0 3 * * *`), **keep the latest 30**. Run it once by hand and check that the dump arrives. The `uploads`
   volume holds only source maps and debug files (none uploaded yet) and needs no backup; Valkey holds nothing
   durable.

## Verify (test exception)

After the DSNs are set and a deploy from `main` went through:

1. **API:** the image is distroless (no shell), so on the server run the API's own error-tracking module in
   the running `api` container (find its name with `docker ps`):

   ```sh
   docker exec <api container> /nodejs/bin/node --input-type=module -e "
     const t = await import('/app/dist/error-tracking.js');
     t.initErrorTracking({ dsn: process.env.GLITCHTIP_DSN, service: 'api', environment: 'production' });
     t.captureError(new Error('glitchtip smoke: weight 81.4 for runner@example.com?token=secret'),
       { userId: '00000000-0000-4000-8000-000000000000', route: '/v1/smoke', requestId: 'smoke' });
     await t.flushErrorTracking();"
   ```

   It appears in the `api` project within a minute. The worker uses the same module (`service: 'worker'`, in the
   `worker` container).
2. **Web (browser):** on `https://app.enduva.de`, signed in with a synthetic account, run in the devtools console
   `setTimeout(() => { throw new Error('glitchtip smoke: weight 81.4 ?token=secret'); })`. The SDK's global
   handler reports it (network tab: a `POST` to the same-origin tunnel `/relay` with status 200, and no request to
   `errors.enduva.de`; the web server forwards it); it appears in the `web` project with the account's UUID as
   user. Repeat once with a content blocker (Safari with one enabled, or uBlock Origin): the event still arrives.
3. **Inspect the stored events** (the G1 check of 0.12e): open each event, **JSON** view. Expected:
   - `user` has only `id` (the UUID); browser events reach GlitchTip through the tunnel, so any `ip_address` is at
     most the web server's, never the user's (#179);
   - the exception value is `[Filtered]`: no message text reaches GlitchTip, only type, stack, route and request
     ID (find the full context in the logs by the request ID);
   - no `request.data`, `cookies`, `headers` or `query_string`, no `extra`, no breadcrumbs with bodies or query
     strings, no health values anywhere.

   Record the result (screenshots without the DSN) in #22 or the G1 checklist. Resolve and delete the test
   issues afterwards.

## Operations

- **Upgrade:** a PR changes the GlitchTip (and Postgres/Valkey) digests in `deploy/glitchtip/compose.yaml`;
  after the merge paste the file into Dokploy and redeploy. `migrate` runs the migrations before `web` and
  `worker` start. Read GlitchTip's release notes for a new major version first.
- **Rotate the secret key or DB password:** change the value in Dokploy and redeploy (the DB password also needs
  `ALTER ROLE glitchtip PASSWORD …` in the `postgres` container first). Rotating `SECRET_KEY` signs everyone out.
- **Restore:** restore the latest dump into the `postgres` service (stop `web` and `worker` first), then start
  them again. Events older than 30 days are gone by design.
