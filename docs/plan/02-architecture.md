# 02 — Architecture

## System overview

```mermaid
flowchart LR
  subgraph Clients
    LP[Landing page<br/>TanStack Start, prerendered]
    WEB[Web app<br/>TanStack Start SSR]
    IOS[iPhone app<br/>SwiftUI]
    WATCH[Watch app<br/>SwiftUI]
  end

  subgraph Dokploy["Dokploy (Docker Compose)"]
    API[API<br/>NestJS]
    WORKER[Worker<br/>NestJS, pg-boss]
  end

  subgraph Supabase["Supabase Cloud (EU)"]
    AUTH[Auth]
    PG[(Postgres)]
    STORE[Storage]
  end

  HK[(Apple Health)]
  OAI[OpenAI API]
  OFF[Open Food Facts API]
  TILES[Map tiles]

  WATCH <-- WatchConnectivity --> IOS
  WATCH -- direct sync when phone unreachable --> API
  IOS <--> HK
  WATCH <--> HK
  IOS -- REST + JWT --> API
  WEB -- REST + JWT --> API
  IOS -- sign-in --> AUTH
  WEB -- sign-in --> AUTH
  API --> PG
  API --> STORE
  API -- enqueue --> PG
  WORKER -- jobs --> PG
  WORKER --> OAI
  API --> OAI
  WORKER --> OFF
  API --> OFF
  WEB --> TILES
```

Key points:

- **Clients talk to Supabase only for authentication.** All data access goes through the NestJS API, which owns validation, authorisation and business rules. RLS policies protect against mistakes (defence in depth), and the API connects with a role that respects them where practical.
- **Apple Health is only reachable on Apple devices.** The iPhone (and Watch) app is the bridge: it reads HealthKit data, pushes it to the API and writes Enduva data back to Health.
- **Heavy or slow work runs in the worker**: file parsing, OFF imports, AI analysis, stats recomputation. It uses the same codebase and image as the API with a different entrypoint.

## Tech stack

| Layer | Choice | Notes |
| --- | --- | --- |
| Language (TS) | TypeScript 7 (`typescript@7`, native CLI `tsc`) | Type checking only. Emit is done by SWC / Vite / esbuild (see below) |
| Package manager / build | pnpm workspaces + Turborepo | Remote caching optional |
| API framework | NestJS 11+ (runtime packages only, no Nest CLI) | Built with `@swc/cli` + `@swc/core` directly (`legacyDecorator`, `decoratorMetadata`). Dev: `swc --watch` + `node --watch` |
| Validation & contracts | Zod 4 schemas in `packages/contracts` | Shared by API + web. OpenAPI generated from them |
| ORM / migrations | Drizzle ORM + drizzle-kit | drizzle-kit generates SQL into `db/migrations/`, applied by our own runner ([ADR-0010](../adr/0010-self-hosted-postgres.md)). RLS policies in SQL |
| Jobs | pg-boss behind a `JobQueue` interface | Runs on the one self-hosted Postgres (schema `pgboss`, ADR-0010). Supabase Queues/pgmq rejected (see T16) |
| AI | Vercel AI SDK (`ai`) with OpenAI provider | Structured output via Zod, tool calling for the coach. Model IDs via env |
| Web | React 19 + TanStack Start 1.x (TanStack Router, Vite, SSR, Node server output; exact output preset pinned in 0.12a) | TanStack Query (generated API client; **a new `QueryClient` per SSR request/router instance**, never a module-level singleton, so no user's data can leak through a shared server cache), TanStack Form, TanStack Table, Paraglide JS (i18n), Tailwind CSS 4, Radix-based components (shadcn/ui pattern), MapLibre GL (`react-map-gl`), Recharts/ECharts |
| Landing | TanStack Start with static prerendering of all routes | Same design tokens and UI package as the web app |
| Lint / format | oxlint (type-aware via `tsgolint`, which builds on the TS 7 native compiler) + **oxfmt** (Oxc formatter), used directly. Our scripts never call Prettier | typescript-eslint relies on the TS JS API that TS 7 lacks. TanStack's route generator invokes Prettier (a transitive dependency) with its TypeScript parser, and oxfmt ships a bundled copy of that parser; both are allowlisted (see the TS 7 toolchain section) |
| Tests (TS) | Vitest (+ `unplugin-swc` for Nest), Playwright E2E, Testcontainers or Supabase local for integration | |
| iOS / watchOS | Swift 6.4, SwiftUI, SwiftData, HealthKit, WorkoutKit, ActivityKit, WidgetKit, VisionKit | Xcode 27, iOS/watchOS 27 deployment target |
| Swift API client | Apple `swift-openapi-generator` from the API's OpenAPI spec | Regenerated in CI. Diff checked |
| Swift auth | `supabase-swift` (Auth only) | |
| Swift lint / format | SwiftLint + `swift-format` | |
| Error tracking | Self-hosted GlitchTip (Sentry protocol) | Sentry SDKs for Node, React, Swift |

### TypeScript 7 toolchain (needs validation in spike 0.3)

TS 7 ships the Go-based compiler but **not the full JS compiler API**. That affects any tool that embeds TypeScript:

| Tool | Problem | Plan |
| --- | --- | --- |
| NestJS DI (`emitDecoratorMetadata`) | Needs metadata emit | **SWC directly** (`@swc/cli` + `@swc/core` with `legacyDecorator` and `decoratorMetadata`) emits metadata. **Not** via the Nest CLI (`nest build`/`nest start`), because the Nest CLI has a direct dependency on an older `typescript` package. Dev mode uses `swc --watch` + `node --watch`. TS 7 `tsc --noEmit` is the only type checker |
| NestJS Swagger compiler plugin | Runs as a TS compiler plugin, which is unavailable with SWC + TS 7 | **Not used.** OpenAPI is generated from the Zod contracts in `packages/contracts` (e.g. `zod-openapi`), independently of Nest decorators and compiler plugins |
| React / TanStack Router | `.tsx` is plain TypeScript. TanStack Router's Vite plugin generates the route tree (`routeTree.gen.ts`) as a `.ts` file. TanStack's packages are moving to TypeScript 7 upstream, but the upstream workspace still uses a TS 6 dev compiler, so consumer compatibility is **not assumed**. The spike verifies the pinned consumer stack, including typed server request context if we use it | **No special checker needed:** TS 7 `tsc` type-checks components and the application code that consumes the generated route tree (route params, search params, loaders). The generator adds `// @ts-nocheck` to `routeTree.gen.ts` by default, so the file itself isn't checked. Its types flow into the consuming code, which is. Route generation runs before `tsc` in CI (the generator also works without starting the dev server). Any optional pre-7 TypeScript peer of a TanStack/Vite package must stay uninstalled (lockfile audit). (SvelteKit was dropped because `svelte-check` needs TS 6 next to TS 7; former O10) |
| typescript-eslint | Uses the JS API | Use oxlint with type-aware rules (`tsgolint`) instead |
| drizzle-kit, vitest | Transpile via esbuild/oxc | Expected to work. Verify |

**Spike 0.3 acceptance (all in CI, no TS 6 in the lockfile):**

1. A representative Nest controller + service + guard with constructor injection boots and passes an e2e test (proves decorator metadata via SWC).
2. TS 7 `tsc --noEmit` fails on an intentional type error in `apps/api`, `packages/*`, `apps/web` and `apps/landing`.
3. A Zod contract → `openapi.json` → `swift-openapi-generator` client compiles for that route, and the web client types are generated from the same spec.
4. In both React apps, a broken component prop and a broken route param, search-param or loader type **in application code that consumes the generated route tree** (e.g. a wrong `useParams`/`useSearch` field or a `Link` to a non-existent route; the generated `routeTree.gen.ts` itself carries `@ts-nocheck`) fail CI. Nothing in the toolchain pulls in TypeScript 6 (checked with `pnpm why typescript`).
5. oxlint type-aware rules run on top of the TS 7 compiler.
6. **Pinned candidate stack** (exact versions in ADR-0001). `pnpm install --frozen-lockfile`, route-tree generation, type-check and **production builds** of `api`, `web` and `landing` all pass, and a CI **lockfile audit** fails if the resolved lockfile contains any `typescript` below 7, any alias of it (`npm:typescript@…`), or any other pre-7 compiler package.

If any criterion can't be met **without** TS 6, the spike stops, documents the gap in ADR-0001 and the lead decides (T1, W13). No silent fallback.

**Bundled TypeScript (T1 clarification, owner ruling on PR #97).** Some tools ship TS < 7 *parser* code inside their own files without depending on a `typescript` package: `@tanstack/router-generator` formats `routeTree.gen.ts` with Prettier, whose `typescript` parser bundles TS 6.0.3, and oxfmt ships a re-bundled copy of that parser. That is tolerated only for parsing or formatting, and only for copies listed in the **bundled-TS allowlist** (`ts-bundled-allowlist.json`: package, exact version, bundled TS version as detected, files with SHA-256 digests, direct consumers with exact versions, usage, reason; all required and non-empty). A CI audit scans the installed `node_modules` for TypeScript compiler code (by its diagnostic-table keys and version constants) and fails on any unlisted copy, on any change of an allowlisted package's version, detected bundled TS version, files or file digests, or direct consumers, and on stale entries. It cannot judge usage and reason; that is the review of the allowlist change. A bundled TS < 7 that type-checks, provides a language service or emits is never allowlistable. Method and limits are in ADR-0001.

## Repository layout

```
enduva/
├─ apps/
│  ├─ api/                 NestJS API + worker entrypoint
│  ├─ web/                 TanStack Start web app (app.enduva…)
│  ├─ landing/             TanStack Start landing page, prerendered (enduva…)
│  └─ apple/               Xcode project: Enduva (iOS), EnduvaWatch (watchOS), widgets, shared Swift packages
├─ packages/
│  ├─ contracts/           Zod schemas, DTO types, OpenAPI generation
│  ├─ domain/              Pure TS domain logic (calorie goals, 1RM, splits, units) — no I/O
│  ├─ db/                  Drizzle schema, queries, seed scripts
│  ├─ i18n/                Shared message catalogs (de, en) for web + landing
│  ├─ ui/                  Shared React components + design tokens
│  └─ config/              Shared tsconfig, oxlint, oxfmt, vitest presets
├─ supabase/               Supabase CLI config, migrations, seed.sql
├─ deploy/                 compose.yaml, Dockerfiles, Dokploy scripts
├─ docs/
│  ├─ plan/                This plan
│  └─ adr/                 Architecture Decision Records
├─ .github/                Workflows, PR template, CODEOWNERS
├─ AGENTS.md               Rules for coding agents (also read by Claude via CLAUDE.md)
└─ CLAUDE.md               → points to AGENTS.md
```

Swift code that runs on both iPhone and Watch (models, sync engine, HealthKit mapping, API client) lives in a **local Swift package** inside `apps/apple/` (`EnduvaKit`). That keeps targets small and testable.

## API design

- REST under `/v1`. Resources: `/me`, `/activities`, `/exercises`, `/routines`, `/workouts`, `/foods`, `/diary`, `/goals`, `/body`, `/plans`, `/ai/*`, `/sync`, `/exports`.
- **OpenAPI 3.1** generated at build time and committed (`apps/api/openapi.json`). CI fails if it is out of date. Web and Swift clients are generated from it.
- **Extensible response values** use OpenAPI `type: string` with the known values listed in the description. Clients accept and preserve unfamiliar strings and use a safe fallback where they interpret them. Request fields keep explicit enums where the server requires a known value. A new value on an open response field can ship in `/v1` if existing clients can still use the response safely. Closed response values stay fixed within a released API version. Audit and migrate existing response enums before G2 ([ADR-0008](../adr/0008-response-enums.md)).
- Errors follow RFC 9457 (problem+json). Every error has a stable `code` that the clients translate.
- Cursor pagination, `ETag`s on detail resources, `Idempotency-Key` header on all POSTs from mobile.
- Timestamps in UTC (ISO 8601). Users have an IANA time zone. Diary days are computed in the user's zone.

## Authentication & authorisation

1. Clients sign in with Supabase Auth (email + password, magic link, Google OAuth, Sign in with Apple).
2. Clients send the Supabase access token as `Authorization: Bearer` to the API.
3. **Token verification:** the API verifies the JWT against Supabase's **JWKS** (asymmetric signing keys, cached with rotation support). It accepts only the asymmetric algorithm configured for the project (e.g. `ES256`) and never `HS256`/`none`. It requires the exact per-environment `iss` (`https://<project>.supabase.co/auth/v1`, local URL in dev), `aud = authenticated`, `role = authenticated`, and a valid `exp`/`iat` with small clock-skew tolerance. Only then is `sub` trusted as the user ID. Asymmetric signing keys are enabled in **local and hosted** environments, so the JWKS path is tested everywhere.
4. **Account/session status:** a verified token can outlive logout, device revocation or account deletion (until `exp`). On **every** request (reads, writes, sync pulls, file downloads, upload-URL creation) and before each **queued job** runs, the API checks that the profile is active (not deleted or locked) and that the token's `session_id` still exists and its device isn't revoked. This check is **synchronous and uncached**: an indexed lookup of profile, session and device status inside the request's own transaction, so once a revocation has committed, no later request is authorised. Only the JWKS keys are cached. Tests: reusing a deleted account's unexpired token → 401 everywhere. A revoked device's unexpired token → `401 device_revoked`, **also with a warmed authorization cache** (revoke right after a successful request).
5. On the user's first request, the API creates their `profiles` row (or a DB trigger on `auth.users` does it).
6. **Authorisation:** resource ownership checks in services. `role` (user/admin) and **entitlements** live in our DB, not in the JWT, so they can change without re-login. The admin area (5.3) checks `role = 'admin'` on every admin endpoint and again in each admin database function; only an operator sets the role ([ADR-0012](../adr/0012-admin-area-and-ai-kill-switch.md)).

### Tenant isolation (ADR-0002, task 0.7)

RLS is only a safety net if the API actually runs **under** it, so:

- **Least-privilege roles:** `enduva_api` (request path) and `enduva_worker` (jobs) are custom roles **without** `BYPASSRLS` and not table owners. Migrations run as a separate owner role. `service_role` is never used by the running API.
- **Transaction-local identity:** every request runs its queries in one transaction that first executes `set_config('request.jwt.claims', <verified claims>, true)` / `set local role`. Nothing is session-scoped, so this also works behind a **transaction pooler**, should one be added (ADR-0010: the stack connects directly).
- **No Data API exposure:** API-only tables are not granted to `anon`/`authenticated`, and the API schema isn't exposed through PostgREST, because clients never query Supabase directly.
- **Worker jobs** carry a `user_id`, and the worker sets the same transaction-local identity per job. Cross-user jobs (imports of global catalogs) use a dedicated catalog-writer role limited to catalog tables.
- **Private file downloads** (exports, original activity files, meal photos, avatars, share-link media) are **never handed out as Supabase signed URLs**. Clients fetch them through API endpoints (`/v1/files/:id`, share endpoints) that run the full authorisation check on **each** request and stream the object from Storage server-side with `Cache-Control: no-store`. **All buckets are private**, with no Storage policies for `anon`/`authenticated`, so clients can't read objects directly. Only the API's server role can. A revoked device or a revoked share link is therefore blocked for **every request started after the revocation**. Streams already in flight at that moment are not cut off. They are short (bounded file sizes, no resumable downloads), which is accepted. Tests: direct Storage reads with a user JWT are denied for every bucket. Uploads still use short-lived signed **upload** URLs, and the processing job re-checks authorisation and consent before using the file. Test: a download link obtained before revocation returns 401/404 afterwards.
- **Tests:** an integration suite runs as user A against user B's data (parent and child tables, private custom foods/exercises, storage paths) **through the API's real login role**, and every query must return nothing or 404.

## Apple Health & sync

### HealthKit (iPhone)

- **Read:** `HKWorkout` (running, cycling, hiking, walking→hiking mapping optional, swimming), `HKWorkoutRoute`, heart rate, active energy, distance, cadence/power where present, swimming strokes/laps, body mass, **VO2max** (`vo2Max`) and **resting heart rate** (for training load and thresholds).
- **Write:** dietary energy + macros + water (per diary entry, with HK metadata linking back to Enduva IDs), body mass, Enduva strength workouts (from Watch/iPhone).
- **Change tracking:** `HKAnchoredObjectQuery` with persisted anchors, plus `HKObserverQuery` + background delivery, so new workouts sync without opening the app.
- **Dedupe:** each imported record stores `source = healthkit` + `external_id = HK UUID`. Workouts that Enduva wrote itself carry an Enduva ID in metadata and are skipped on import.
- **Streams:** samples are resampled to 1 Hz (or per-sample for low-frequency data) and uploaded compressed. The server keeps the full stream plus a downsampled version for charts ([ADR-0003](../adr/0003-activity-streams.md): the full stream as a gzip JSON object in Storage, the chart preview, route polyline and splits in the database).

### Offline-first sync (iPhone + Watch ↔ API)

The sync contract is specified in ADR-0004 and covered by a dedicated test suite before any feature relies on it.

- **Local store:** SwiftData with client-generated UUIDv7 IDs. Every local change writes an **outbox mutation** `{mutation_id, entity, entity_id, op (upsert/delete), base_version, payload, client_time}`.
- **Push:** `POST /v1/sync/push` takes batches. `mutation_id` is unique per user, so a duplicate delivery (Watch → iPhone relay **and** Watch → API directly, retries after timeouts) returns the stored result instead of applying twice.
- **Commit-ordered change feed:** each user has a `sync_state(user_id, last_seq)` row. Every write transaction increments it with `UPDATE … RETURNING` and stamps the changed rows with that `change_seq`. The row lock is held until commit, so a user's changes **become visible in sequence order** and a pull can never skip a lower sequence that commits later. Tested with parallel write transactions and interleaved pulls against real Postgres.
- **Pull:** `GET /v1/sync/pull?cursor=…` returns all rows and tombstones after the cursor, paginated, plus the new cursor. The cursor is a **composite, unique position** `(change_seq, entity, id)` with a stable sort order, so a transaction that stamped more rows than fit on one page continues exactly where the previous page ended.
- **Stale writes (optimistic concurrency):** a mutation carries the `base_version` it was made against.
  - `base_version` = current version → applied, version + 1.
  - Stale `base_version` → **rejected with a conflict result** containing the current server record. The client then applies a per-entity policy. For workout sets and diary entries, the server state is kept and the local change is shown as a "changed on another device" notice the user can re-apply. No silent overwrite.
  - Creates (no `base_version`) never conflict, because IDs are client-generated UUIDs.
  - **Update or delete of an absent row** (never existed, or purged after tombstone retention) → conflict `gone`. The client drops the change and shows a notice. An update carrying a base version is **never** treated as an upsert/create.
- **Deletes:** soft deletes produce tombstones. A delete **wins** against any update, so a delayed Watch edit can't resurrect a deleted set. Restoring is an explicit user action (its own `restore` op with the tombstone's version) that creates a new version.
- **Tombstone retention:** 90 days. A cursor that may have missed a purged tombstone (below the user's purge watermark, ADR-0004) gets `410 Gone`. The client then performs a **full resync**: the server returns a paginated snapshot of the live rows up to a **watermark** (the `sync_state.last_seq` read with the first page, each page in a `REPEATABLE READ` transaction); rows written after the watermark arrive through the pull that follows. The client replaces its store, continues pulling from the watermark, and rebases its still-unsent outbox on top. Rebase **preserves each mutation's op and base version**: an update stays an update and is never turned into a create.
- **Required tests:** duplicate delivery via two paths, stale update after delete, **offline edit reconnecting after the target was deleted and purged**, concurrent edits from Watch and iPhone, a multi-row transaction straddling a page boundary, a concurrent write during snapshot creation, cursor expiry + full resync with a pending outbox, and offline create → edit → delete before the first sync.

### Watch credentials

The Watch has its own keychain, so keychain access groups **can't** share the iPhone's session with it. The Watch therefore gets its own **device-specific session**:

1. On the iPhone, the signed-in app requests a short-lived, single-use **device link code** (`POST /v1/devices/link`) and sends it to the Watch via WatchConnectivity.
2. The Watch exchanges the code (`POST /v1/devices/exchange`) for its **own Supabase session**, which the API mints server side with a one-time token and registers before returning it ([ADR-0005](../adr/0005-watch-device-session.md)). The result is a separate session ID and refresh token, registered in `devices`.
3. The Watch stores the session in **its own keychain** and refreshes it independently, so it works with the phone offline (Wi-Fi/LTE).
4. **Revocation:** sign-out or account switch on the iPhone revokes all device sessions server-side and tells the Watch (WatchConnectivity) to wipe its keychain and local store. A "Devices" list in settings revokes single devices. Revoked sessions fail the session check, which runs on **every** request including reads, sync pulls and signed-URL creation (see Authentication). A removed Watch may never receive the wipe message, so it also **wipes its local account data** as soon as any API call returns `401 device_revoked`, **or on terminal session loss** (refresh token rejected, e.g. after it reconnects with an expired access token). Unsynced local changes are lost in that case, which is acceptable for a revoked device. It never serves cached data from a revoked account. Tests cover reconnect after JWT expiry.
5. Validated on a real paired device: setup, token expiry with the phone switched off, recovery after revocation, and a **revoked, disconnected Watch with an unexpired token** (must get no private data on any endpoint).

### Strength session recording (Watch ↔ iPhone)

Apple's mirroring model: the **Watch owns the primary `HKWorkoutSession`**, and the iPhone gets a mirrored session.

| Mode | Started on | Recorder (primary session) | HealthKit save authority | HR |
| --- | --- | --- | --- | --- |
| Watch-only | Watch | Watch | Watch | yes |
| Mirrored | Watch, or iPhone with a reachable paired Watch (`startWatchApp(toHandle:)` wakes the Watch, which creates the primary session) | Watch | **Watch only** | yes |
| Phone-only | iPhone, no Watch available or user chooses "without Watch" | iPhone (saves an `HKWorkout` over the workout's start and end when it ends; a live iPhone workout session is a follow-up) | iPhone | from other sources only |

- Activity types: `traditionalStrengthTraining`, `functionalStrengthTraining`, `highIntensityIntervalTraining`.
- **Set logging is Enduva data, not HealthKit data.** Set edits on either device become outbox mutations (same IDs and semantics as the sync protocol). During a mirrored session they are exchanged live over the session's data channel (`sendToRemoteWorkoutSession`), and both devices also push them to the API. Duplicates are removed by `mutation_id`.
- **Disconnect:** both devices keep logging locally. On reconnect, mutations are exchanged, and either way the API converges them. Only the primary device ends and saves the `HKWorkout` (tagged with the Enduva workout ID). The other device never saves a second one.
- **Watch becomes unavailable mid-session** (battery, out of range): the iPhone continues logging sets. The Enduva workout is sync data and stays intact regardless of what happens to the HealthKit session.
- **Finishing while the Watch is unreachable:** the iPhone records a durable `finish` mutation with the authoritative end time (synced to the API) **and** queues it with `transferUserInfo` (guaranteed, queued delivery). The Watch applies it from whichever channel arrives first (WatchConnectivity or its next sync pull), ends the session with that end date and saves.
- **Unrecoverable HealthKit session** (`recoverActiveWorkoutSession` is crash recovery and can fail, e.g. after power loss): the Enduva workout stays complete. The iPhone takes over saving **only on a positive signal**: the Watch explicitly reported `healthkit_status = lost`. There is **no timeout-based takeover**, because a timeout can't tell a lost recording apart from a successful save whose acknowledgment or HealthKit sync is delayed. While the outcome is unknown, the workout shows "Health save pending", and the user can trigger "Save to Health from iPhone" manually after a warning.
- **Exactly-once, by reconciliation:** every HKWorkout carries the Enduva workout ID **and a recorder marker** (`enduva_recorder = watch | iphone | iphone_fallback`, plus the recording session's UUID; `iphone` marks a phone-only save) in its metadata. Before saving, each device checks its HealthKit store for a workout with that ID **from the same recorder**. Only a match with `enduva_recorder = watch` and its own session UUID counts as the Watch's own save. An iPhone fallback never stops the Watch from saving its recording (with HR). The reconciliation below then removes the fallback. Because HealthKit syncs between Watch and iPhone, duplicates can still occur in rare races (e.g. the Watch saved successfully, its acknowledgment was lost, and the user triggered the iPhone fallback). For that case the iPhone runs an **anchored observer for Enduva-tagged workouts**: if a Watch-saved workout (with HR) and an iPhone fallback for the same Enduva ID both exist, the iPhone **deletes its own fallback** (apps can only delete samples they created). The end state is one workout, preferring the Watch's recording. A Watch that already reported `lost` has no session left and never saves later.
- Live Activity on the iPhone in mirrored and phone-only modes.

## AI architecture

```
apps/api/src/ai/
  ai.module.ts          provider setup (AI SDK)
  models.ts             model registry from env (role → LanguageModel)
  features.ts           feature → AI consent purpose + model role
  egress.ts             gate: account + health-data + AI consent, re-checked right before every provider call
  run.ts                runs a versioned prompt through the gate, structured output, one retry
  usage/                token + cost accounting, per-user quotas, entitlements check
  nutrition/            photo + text → items, grams, clarifying questions
  training/             activity analysis, plan generation, plan adaptation
  coach/                chat with tool calling (read and write tools over user data, ADR-0011)
  prompts/              versioned prompt templates (de/en), tested with fixtures
```

- **Provider abstraction:** AI SDK `LanguageModel` instances are resolved from a model registry (`AI_MODEL_FAST`, `AI_MODEL_SMART`, `AI_MODEL_VISION`). OpenAI is the default provider. Others are a config change away. Without `OPENAI_API_KEY` and all three model IDs, AI is unavailable and nothing is sent. Tests never call a provider: they replay recorded fixtures (`apps/api/test/fixtures/ai`), and a request that differs from its recording, or a recording of another prompt version, fails.
- **Structured outputs everywhere.** Every response is validated with Zod. Invalid output → one retry → user-facing error.
- **Nutrition recognition flow:**
  1. Client uploads a photo (to Supabase Storage via a signed URL) and/or text.
  2. `POST /v1/ai/nutrition/recognitions` → the model returns candidate items with estimated grams, confidence and **clarifying questions** (each with suggested answers).
  3. Client shows the questions. The user answers → `POST …/recognitions/:id/answers` → refined items.
  4. Each item is **matched to the food DB** (Postgres full-text + trigram search on BLS/OFF/custom foods, with the AI producing a normalised search term). If nothing matches well, a nutrition estimate is used and flagged as "AI estimate".
  5. The user confirms or edits, and the entries go into the diary. Nothing is logged without confirmation.
- **Food recognition (3.8a):** `app.ai_recognitions` is the recognition's state and the worker's queue (polled every 3 s). A description is queued at once; a photo first goes to the private `meal-photos` bucket through a short-lived (5-minute) HMAC-signed API upload link (`PUT /v1/ai/nutrition/recognitions/:id/photo`, which verifies the session, account, consents and `awaiting_upload` state within the 20-minute submission deadline before storing once without overwriting) and is queued on submit; abandoned uploads release their quota reservation at the submission deadline. The worker claims the call (`claimed_at`, so it is sent once across workers; a claim older than 10 minutes is failed, not resent), checks the account and consents before reading the photo, strips its metadata (EXIF/XMP/text chunks), sends it once (`nutrition-recognition` prompt, vision model; no structured-output retry with an image) and deletes the photo right after; a sweep every 5 minutes (also what reconciles a Storage write that finished after the API aborted its upload, #590) fails recognitions still `awaiting_upload` past the deadline under their row lock (so it never races a submit) and removes any meal photo whose recognition is no longer awaiting its photo or first call (or whose account is deleted/deleting) as well as any other photo older than 3 hours. A first call still queued 3 hours after its recognition was created fails with `photo_missing` and loses its photo (one a run holds within its claim lease is left to that run), and a label photo is removed only under the advisory lock its read holds (reads time out after 5 minutes), so every photo is gone within the privacy policy's 4 hours. On iOS, a queued photo whose attempt expired keeps its photo and is retried under a new recognition id. The model's items (name, catalog search term, grams, confidence, a nutrient estimate in the diary's snapshot fields) and at most 3 questions are repaired on the server. For a grouped dish, the portion picker owns the eaten share. The worker drops questions classified as `eaten_share` before assigning question IDs. Explicit shares from the description still prefill the picker. The answers queue one refinement (`nutrition-refinement`: the first estimate and the answers, no photo). Each item has an `id`, so catalog matches (3.8b) attach per item, and confirmed items become diary entries with source `ai_photo`/`ai_text`.
- **Dishes in recognition (#612):** the model groups a dish's ingredients (a home-cooked meal, a recipe; a starter and a main course are two dishes) with the whole dish's amounts and the share eaten if the input says so; foods outside any dish and a plain list of foods stay plain items. A client that sends `dishes: true` on create gets `dishes` (name, `eatenFraction`, `itemIds` into `items`) over the flat items, also after the refinement; it confirms a dish by creating it through the dish API (3.9) and logging the eaten share (the whole dish by default). Without the flag (installed builds, whose decoders refuse unknown keys) the response has no `dishes` and each dish is one item: its ingredients summed, times the share eaten.
- **iOS recognition queue (3.8d):** a drain schedules its pending requests oldest first before later sends can join. Consent withdrawal discards unsent requests, and sign-out clears the account queue. Both cancel in-flight sends, including signed photo uploads. A matching create with a client-generated ID replays the original recognition without using quota, including when both requests overlap.
- **Catalog matching (3.8b):** the worker matches each item before it stores the items, in the same transaction as the user (`apps/api/src/ai/nutrition/matching.ts`): it searches the catalog search (BLS, OFF) plus the user's own live custom foods by the item's search term, its name and their rewordings in the BLS vocabulary (a short synonym list, split compounds such as "Hähnchenbrust" → "Hähnchen Brust"), and by single words only if fewer than 3 candidates fit. The text score is lowered by how far a food's energy density is from the model's estimate (cooked vs. raw rice), and a candidate fits above a minimum score. Each item carries `matches`: its best 3 candidates (source, ref, name, nutrients per 100 g/ml), or a single `ai_estimate` (the item's own estimate per 100 g) when none fits. A custom-food candidate is checked against the user's live custom foods on every read and dropped once the food is deleted. Nothing leaves the server for matching. The acceptance check is a 30-meal fixture set with a fixed BLS subset (`ai-nutrition-matching.e2e.test.ts`, ≥ 80 % top-3 on the items the catalog has, and the AI estimate alone for one it doesn't).
- **Nutrition label scans (#472):** "From photo" on the custom-food form takes the 3.8a photo path (signed upload into `meal-photos/<user_id>/labels/<id>`, apart from recognition photos; metadata stripped, sent once on the vision model, deleted right after) but reads synchronously in the API, like routine generation (`POST /v1/ai/nutrition/label-scans`, then `…/{id}/read`). A transaction-scoped advisory lock per user and scan holds from before download through the deletion attempt. A concurrent read of the same scan receives `429 rate_limited`. The `nutrition-label` prompt only transcribes: unreadable values are `null`, and the server converts a per-serving column and sodium (`labelResult`), keeps a barcode only if it is a valid GTIN, and stores nothing. The client pre-fills the form; the web decodes the barcode with `BarcodeDetector` where it can and offers the Open Food Facts product if the barcode is known.
- **Training:** plan generation produces a typed plan (weeks → sessions with structured intervals or strength prescriptions). The server validates it (volume sanity limits, rest days) before saving.
- **Coach:** the chat model gets tools scoped to the current user that read all training, body and nutrition data (#629) and, since #86, change data (nutrition first, then strength and endurance); each change applies at once and shows as a card with undo ([ADR-0011](../adr/0011-coach-chat-tools-and-undo.md)). One thread per user, stored and deletable.
- **Cost control:** every call is logged in `ai_usage` (tokens, model, feature, cost estimate). One daily quota (`AI_DAILY_QUOTA`), which an admin can override per user; quotas per entitlement tier come with subscriptions. A global **AI kill switch** (`ai_kill_switch` feature flag, set in the admin area) refuses every provider call at the egress gate while it is on ([ADR-0012](../adr/0012-admin-area-and-ai-kill-switch.md)). Long-running calls run in the worker and are streamed or polled.
- **Post-activity analysis (1.9):** `app.activity_analyses` is the analysis's state and the worker's queue. A new activity that started in the last 3 days (sync push, file import) or a regenerate request sets it `pending` (only with both consents and quota left, and only with a provider configured); the worker writes it through the gate in the user's language, or drops it if the gate refuses. `GET /v1/activities/{id}/analysis` reports `none`, `pending`, `ready`, `failed` or `unavailable` (no provider, or no AI consent). The quota is `AI_DAILY_QUOTA` calls per user in any 24 hours, or the user's admin override (ADR-0012).
- **Strength workout analysis (#520):** `app.workout_analyses` works the same way for strength workouts: a workout that started in the last 3 days is queued when it is first pushed finished, or on request (`POST /v1/workouts/{id}/analysis/regenerate`); `GET /v1/workouts/{id}/analysis` reports the same states. Its pending rows count towards the same quota.
- **Plan generation (4.2):** `POST /v1/ai/plan-generations` turns fixed choices (focus, sports, experience, weeks, training days, weekly hours) and an optional goal into a plan of whole weeks, synchronously like routine generation (same request egress and per-instance generation slots). The model answers in weeks and days 1–7; the server converts that into planned sessions (rest sessions on days without training) and validates them in `packages/domain` (`planViolations`: range, durations, at most two sessions a day, a rest day and at most the chosen training days per week, the weekly budget, and no week more than 10 % plus 30 minutes above the highest earlier week). A plan that fails counts as invalid output: generated once more, then `ai_output_invalid`. Only a valid plan is saved, as an `active` plan with source `ai` and its prompt and model ([ADR-0009](../adr/0009-training-plans.md)).
- **Routine generation (2.11):** `POST /v1/ai/routine-generations` turns fixed choices (goal, days per week, experience, equipment) into one routine draft per training day. Synchronous: the call egresses in a transaction of the request's user (the API login can't act as the worker), throttled per IP and counted against the daily quota. The model picks exercises by library key only; the server resolves the keys, then repairs the program deterministically to the volume limits in `packages/domain` (`fitProgramToLimits`), so every returned draft passes `programViolations`. Nothing is saved until the client saves the drafts through the routine endpoints. **Progression suggestions** need no AI: double progression from each exercise's last finished workout (`GET /v1/routines/{id}/progression`), deterministic and explainable.
- **Weekly summary (4.7):** `GET /v1/summaries/weekly?week=` summarises one calendar week (the user's `week_start` setting; default the last complete week): planned vs. done sessions of the non-archived plans, activity and workout volume, TSS-equivalent load and RPE, CTL/TSB at the week's end, and the logged diary days against that day's targets, with highlight codes the apps phrase in de/en. It is computed on every request in `packages/domain` (`weeklySummary`), needs the `health_data` consent, involves no AI and stores nothing, so it needs no export or purge of its own. A weekly push notification is not built yet: there is no push infrastructure.
- **Health-data consent at every processing step:** besides ingestion (0.13a), any ordinary processing of stored or derived health data (analysis, recomputation of load series, stats jobs, AI calls) requires an **active health-data consent**. **AI egress requires both** the AI consent and the health-data consent. After withdrawal, the account is in a *consent withdrawn* state: no ingestion, no processing, no AI. **Export and deletion stay available.** The user is told that their health data will be deleted after a 30-day grace period (for export) unless they give consent again; the worker then deletes the health data created before the purge and its objects ([ADR-0007 → Health-data purge](../adr/0007-privacy-event-log.md#health-data-purge)). Consent changes and completed purges are written to the **privacy event log** (G1.3), so a backup restore can't reactivate a withdrawn consent or bring back purged data. The exact handling is confirmed in the legal review (G1.5).
- **Privacy & data processing:**
  - Only feature-relevant data is sent (data-minimised payloads per feature, documented in `docs/privacy/ai-data-flows.md`: which endpoint receives which fields).
  - Consent is purpose-specific (AI nutrition, AI training/coach), stored with timestamp and version, and revocable.
  - The **worker re-checks consent and account status immediately before calling the provider.** Queued jobs of a revoked or deleted user are dropped, not sent. The gate (`egress.ts`) fails closed and holds both consent rows (`for share`) for the duration of the call, so a withdrawal waits for a call in flight and nothing is sent once it has committed. Account deletion is serialized the same way, through a per-user advisory lock the gate holds shared and the deletion-marker writers take exclusively. Calls make no transport retries (at most the one structured-output retry) and ask OpenAI not to store them (`store: false`).
  - **Before the beta gate (see roadmap)**: document the provider terms (OpenAI DPA, no training on API data, retention: default abuse-monitoring retention vs. Zero Data Retention / EU data residency eligibility), the regional processing, and the transfer basis (EU–US Data Privacy Framework / SCCs). Pick the strictest retention setting available to the account.
  - **HealthKit data** is only sent to the AI provider with the user's explicit permission for that purpose, in line with App Review Guideline 5.1.3 (no use for advertising, no sharing beyond the stated purpose). The App Store privacy label lists the AI provider as a processor.

## Food data pipeline

With active health-data consent, interactive food search reorders up to 200 catalog candidates before pagination. Exact displayed names come first. Favourites receive a 0.75 point boost and foods from the latest 50 catalog entries dated today or in the previous 30 days receive 0.4 points. The boosts do not stack. Only the API combines these identifiers with catalog matches. The dedicated catalog receives no diary data, and AI matching keeps its existing scoring.

The food catalog is a **collective database of separately maintained datasets**. Each source keeps its own tables and licence, and search composes them at query time:

| Dataset | Tables | Licence & obligations | Import |
| --- | --- | --- | --- |
| **BLS 4.0** (Max Rubner-Institut) | `bls_foods`, `bls_nutrients` | **CC BY 4.0** (per the blsdb.de download terms; the exact version is pinned in the importer PR): attribution "Bundeslebensmittelschlüssel (BLS) 4.0, Max Rubner-Institut" with licence link, in the food detail view and on the landing page's data-sources page. Changes are indicated | One-time import + update script (`packages/db/scripts/import-bls.mjs`), keeping the BLS codes |
| **Open Food Facts** | `off_products`, `off_nutrients` | **ODbL 1.0** (database) / DbCL (contents): attribution "© Open Food Facts contributors, ODbL" in every view showing OFF data and on the data-sources page. The OFF tables stay an **independent dataset**: no mixing with BLS or user data. If we publicly use an adapted OFF dataset (normalisation, corrections), we **offer it under ODbL** (downloadable dump of the OFF-derived tables + transformation scripts, linked from the data-sources page) | (a) On-demand barcode lookup via OFF API → cached in `off_products`. (b) DACH import from the OFF dump (300,000 products by default, or all eligible products with `--limit all`), refreshed weekly. Respect API rate limits and a proper User-Agent |
| **Custom foods** | `custom_foods` | Private per user (RLS), never merged into the OFF/BLS datasets, never exported in the ODbL offer | User-created, or "save AI estimate as food" |

- **Catalog storage (ADR-0010, replacing #553's dedicated database):** BLS and OFF are the schema `catalog` of the one
  database, owned by `catalog_owner`. The API and the worker read it in their normal transactions; the imports and
  the daily sync run as `food_catalog_app`, whose privileges end at that schema. Custom foods remain in `app`.
- **Composable search:** a search function queries each dataset separately (Postgres `tsvector` de/en + `pg_trgm`) and merges the results ranked by match quality, source quality, completeness and per-user popularity (recents/favourites). Compound tokens of five or more characters also match names with spaces or hyphens through compact search keys. `pgvector` embeddings can be added later.
- **References:** diary entries and recipe ingredients reference `(source, source_id)` and store a **nutrient snapshot**, so history is stable and datasets can be refreshed independently.
- **Data-sources page** (landing + in-app "About"): lists every dataset, its licence, its attribution and the ODbL offer link. Required before G1.

## Internationalisation

- **Web app (SSR):** Paraglide JS with message files in `packages/i18n/messages/{de,en}.json`. Locale from user setting → `Accept-Language` → `en`, resolved per request.
- **Landing (static):** no request-time negotiation. The prerender configuration lists the **concrete URLs for both locales** (following Paraglide's TanStack Start prerender guide), so every page is prerendered under **explicit locale paths** (`/de/…` and `/en/…`, including legal and data-sources pages) with the matching `<html lang>` and `hreflang` alternates. `/` is a static page that links to both and redirects client-side based on `navigator.language`. Task 0.10 verifies direct loads of `/de/…` and `/en/…` from the built static image.
- Apple: String Catalogs (`Localizable.xcstrings`), and the same keys where it makes sense.
- API: returns error **codes**, not prose. AI prompts carry the user's locale so model output is in the right language.
- Data: `exercise_translations`, `food_translations` (locale, name, aliases).
- Formatting: always metric.

## Maps & tile privacy

- Web maps use MapLibre GL with **OpenFreeMap** vector tiles, but **never directly from the browser**. A first-party **tile proxy** (`tiles.enduva.de`, a caching reverse proxy in the compose stack) fetches the tiles. It strips cookies, `Referer`, user agents and any user identifiers, and caches aggressively. Its own access log is off, and the ingress doesn't log tile paths with client IPs or referrers, so viewport coordinates are never stored next to a person. OpenFreeMap therefore only ever sees our server's IP and cached-tile misses, never which user views which area. The style URL is configurable (Protomaps/MapTiler later).
- iOS uses MapKit (Apple's maps, covered by Apple's privacy terms and the App Store privacy label).
- **Public share pages:** the viewport and all tile requests are derived **only from the redacted route** (privacy zones removed), also in the publishing preview. Hidden routes load no map tiles at all.
- Verified with a browser network check (Playwright): no requests to third-party tile hosts, no `Referer`, and on share pages no tiles for areas inside privacy zones. Locale-aware number/date formatting (`de-DE` uses decimal commas).

## Security baseline

- HTTPS everywhere (Traefik via Dokploy, Let's Encrypt).
- CORS: only the app and landing origins. Mobile apps aren't subject to CORS.
- Rate limiting per IP + per user (`@nestjs/throttler`, stricter for auth-adjacent and AI routes).
- Upload validation (size, MIME, image re-encoding), signed upload URLs with a short TTL.
- Dependency updates via Renovate. `pnpm audit` + CodeQL in CI.
- Secrets never in the repo (the repo is public). Gitleaks runs in CI.
