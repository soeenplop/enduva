# @enduva/error-tracking

The privacy scrubber for error events sent to self-hosted GlitchTip (Sentry protocol, task 0.12e). Every JS
client and server spreads `privacyOptions` last into its Sentry SDK `init`:

```ts
Sentry.init({ dsn, environment, ...privacyOptions });
```

- `sendDefaultPii: false`.
- `beforeSend` (`scrubEvent`) keeps an **allowlist** of event fields: no request or response bodies, cookies,
  headers, query strings, `extra`, unknown contexts or tags, or local variables. The only user field is a
  pseudonymous `id` (our internal user ID, never an email), plus `ip_address: null`.
- **No free text:** exception values (linked `cause` errors included) and messages become `[Filtered]`. Any
  message can echo request input, e.g. a database error with its bound parameters, so pattern-matching secrets
  out of text isn't attempted. Errors are grouped and debugged by type, stack frames, route, request ID and
  release.
- `beforeBreadcrumb` (`scrubBreadcrumb`) drops console breadcrumbs and keeps of the others only type, level,
  category, timestamp, method, status and URLs without query string; never their `message`.

Pure TypeScript with only type imports from `@sentry/core`, so it runs in Node and the browser.
