# @enduva/error-tracking

The privacy scrubber for error events sent to self-hosted GlitchTip (Sentry protocol, task 0.12e). Every JS
client and server spreads `privacyOptions` last into its Sentry SDK `init`:

```ts
Sentry.init({ dsn, environment, ...privacyOptions });
```

- `sendDefaultPii: false`.
- `beforeSend` (`scrubEvent`) keeps an **allowlist** of event fields: no request or response bodies, cookies,
  headers, query strings, `extra`, unknown contexts or local variables. The only user field is a pseudonymous `id`
  (our internal user ID, never an email), plus `ip_address: null` so the server doesn't fill in the client IP.
- `beforeBreadcrumb` (`scrubBreadcrumb`) drops console breadcrumbs and keeps only method, status and query-free
  URLs of the others.
- Strings that pass (messages, exception values, tags) lose query strings, fragments, URL credentials, bearer
  tokens, JWTs, email addresses, `{…}` objects and double-quoted values (Postgres and `JSON.parse` quote the
  offending input).

Pure TypeScript with only type imports from `@sentry/core`, so it runs in Node and the browser.
