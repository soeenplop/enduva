# ADR-0012: Admin area, AI quota overrides and the AI kill switch

- **Status:** Proposed (task 5.3, issue [#90](https://github.com/soeenplop/enduva/issues/90)). Becomes Accepted when the
  PR merges under the normal merge rules ([`AGENTS.md` → Merging](../../AGENTS.md#merging), W12).
- **Date:** 2026-12-16
- **Decisions affected:** P2, P20 ([`00-decisions.md`](../plan/00-decisions.md)); R5
  ([`07-risks.md`](../plan/07-risks.md)); [ADR-0002](0002-db-access-and-rls.md) (operator-only `role`, entitlement
  writes); [`02-architecture.md`](../plan/02-architecture.md) (Authorisation, Cost control)

## Context

Task 5.3 asks for an admin area: users, quotas, entitlements and feature flags, including a global AI kill switch
(R5: AI cost and abuse with open registration). There is one admin, the owner. What already existed:

- `app.profiles.role` (`user`/`admin`), in no grant: only an operator sets it (ADR-0002).
- `app.entitlements` (`free`/`premium`, source `manual`/`app_store`/`web`), readable by the API, writable by the worker
  only; nothing reads a tier yet.
- One daily AI quota for everyone, `AI_DAILY_QUOTA` (P20), counted from `app.ai_usage` and the queued analyses.
- The egress gate (`apps/api/src/ai/egress.ts`), which every provider call passes in its own transaction.
- RLS on every `app` table for the transaction's user; cross-user work goes through `SECURITY DEFINER` functions owned
  by `enduva_definer` (ADR-0010).

## Decision

### Who is an admin

An admin is a profile with `role = 'admin'`. The role stays operator-only: there is no endpoint, migration or
configuration that grants it, so no secret or user ID of the owner sits in the repo. An operator sets it once per
environment with psql ([database runbook → Admins](../runbooks/database.md#admins)).

The check happens twice, and neither trusts the client:

1. **API.** Every admin endpoint (`/v1/admin/…`) first runs `assertAdmin`, which reads `app.is_admin()` in the request's
   transaction, and answers `403 forbidden` otherwise; no session is `401` as everywhere. The email search
   (below) runs the admin check in its own transaction before it calls Auth, so a non-admin can't make the API call
   Auth.
2. **Database.** Every admin function starts with `if not app.is_admin() then raise … '42501'`. `app.is_admin()` is an
   invoker function: as `enduva_api` it can only see the caller's own profile (`own_rows`). A bug in the API can
   therefore not open the cross-user functions to another user.

The role is read per request, not from the JWT, so revoking it takes effect on the next request (architecture →
Authorisation).

### Cross-user access through admin functions

The admin needs other users' rows, which RLS hides. Instead of a new role or a `BYPASSRLS` login, four `SECURITY
DEFINER` functions owned by `enduva_definer`, executable by `enduva_api` only:

| Function | Does |
| --- | --- |
| `app.admin_users(query, limit, offset)` | The user list (below), optionally by the beginning of a user ID |
| `app.admin_set_ai_quota(user, quota)` | Sets or clears (null) the user's override; `P0002` for an unknown user |
| `app.admin_set_entitlement(user, tier, valid_until)` | Sets the user's `manual` entitlement; store entitlements stay |
| `app.admin_set_feature_flag(key, enabled)` | Switches a flag |

Each write function inserts its audit entry in the same statement's transaction, so a change without an entry can't
commit. `enduva_definer` gets exactly the table privileges these need, column by column (the catalog test pins them).

### Data minimisation

The user list shows what operations need and nothing else:

- the user ID, when the account was created, an approximate last activity (the latest of the profile change, a device's
  last request and the last AI call), role, language, whether a deletion is pending or the account is suspended;
- the active consent purposes (not their history);
- AI calls in the last 24 hours (what the quota counts) and in 30 days, tokens in 30 days, the effective quota and the
  override;
- the best active entitlement and the admin-set one.

It shows **no health data** and no other profile field (name, birth date, sex, height, goals), and **no email**: emails
live at Auth. An admin may search by an exact email; the API then looks the address up in Auth's user list and uses only
the matching ID, and never returns or stores the email. The web page shows the first block of each ID (the full ID on
hover).

### AI quota overrides

`app.ai_quota_overrides` holds a user's daily quota when it differs from `AI_DAILY_QUOTA` (0 to 10,000; 0 stops the
user's AI). The quota check (`aiCallsLeft` in `apps/api/src/ai/usage.ts`) reads it in the same statement as the usage
count, so the override applies to the user's next request and job, in the API and in the worker, and callers keep
passing the default. Two places that passed an adjusted quota now say what they mean: a worker retry passes `slack: 1`
(its own queued row counts), and a coach turn reserves its model calls in its transaction (`reserveAiCalls`) instead of
passing `quota - steps` to the analysis a logged session queues. The user reads their own override (RLS); only the
admin function writes it. The override is part of the user's data export (without the admin's ID) and goes with the
account.

Quotas per entitlement tier are not built: nothing distinguishes the tiers yet, and an override covers the single
operator's needs. When subscriptions arrive, the tier quota becomes the default the override replaces.

### Entitlements

The model exists (`app.entitlements`, 0.7); the admin sets the user's **manual** entitlement: one row with source
`manual`, updated in place (tier, from now, until an optional end in the future). Store entitlements (App Store, web)
are left alone, and the effective tier is the best one active now (`premium` over `free`). The API still can't write
entitlements (ADR-0002); the admin function can, and only for the source `manual`.

### Feature flags and the AI kill switch

`app.feature_flags` holds global switches, one row per flag ever set; a missing row is off. The only flag is
`ai_kill_switch`. The API and the worker may read the table (a policy `using (true)`, like `auth_cutoff`); only the
admin function writes it.

While the kill switch is on, **no AI call reaches the provider**:

- **The gate.** `aiEgressAllowed` checks the flag first, in the egress transaction, right before every provider call
  (worker jobs, synchronous requests, the coach turn). It refuses like a missing consent: worker jobs are dropped (an
  activity, workout or overall analysis row is removed, a food recognition fails, the weekly plan adaptation falls back
  to the rule-based result), and nothing is sent.
- **Requests** that would queue or make a call answer `503 ai_unavailable`, as when no provider is configured
  (`assertAiSwitchedOn` in routine and plan generation, the coach, the label scan, food recognition and the analysis
  regenerate endpoints). The dish-title suggestion falls back to its non-AI title. A sync push still queues analyses
  of new activities; the worker drops them.

The flag is read uncached in each egress transaction, so it applies from its commit on; a call already in flight
finishes (its transaction started before). One indexed primary-key read per AI call costs nothing worth caching.

### Audit log

`app.admin_audit_log` records each admin action: actor, action (`ai_quota_set`, `ai_quota_cleared`, `entitlement_set`,
`feature_flag_set`), target user, the new and the previous values (`details`, never health data) and the time. It is
append-only: no runtime role may insert, update or delete; the admin functions insert. Admins read it through RLS
(`admin_read`, `using (app.is_admin())`); the page shows the latest 50. An entry outlives both accounts for
accountability, but its `target_user_id` is set to null when that account is deleted (foreign key `on delete set null`),
so the log keeps no link to a deleted person. It is not part of the user's data export: what it records (quota
override, entitlement) is exported in its own tables.

### Web

`/admin` is a server-side guarded route: its loader asks the API (`GET /v1/admin/feature-flags`, through a server
function with the session's token) before anything renders, and a non-admin gets the ordinary 404, so the page doesn't
reveal that it exists. Admins find it linked on their profile page. The page has the kill switch (switching off asks
for confirmation), the user list with search, quota and entitlement forms, and the audit log, in German and English.
The iOS app has no admin area; the admin endpoints are in the generated Swift client only because it covers the whole
spec.

## Consequences

- An operator must set `role = 'admin'` once per environment; the owner's production step is in the database runbook.
- Every AI call does one more primary-key read (the flag).
- A non-admin's request to an admin endpoint costs one query and changes nothing.
- The audit log grows by one row per admin action; with one admin that is negligible. Retention can be added when it
  matters.
- New admin capabilities follow the same pattern: an admin function with `app.is_admin()` and an audit entry, an
  endpoint behind `assertAdmin`, and a row in the authorisation test of every admin endpoint
  (`apps/api/test/admin.e2e.test.ts`).
