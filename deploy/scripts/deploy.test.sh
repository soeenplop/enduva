#!/usr/bin/env bash
# Tests for deploy.sh with a stubbed curl in place of the Dokploy API: a missing digest sends nothing, the stored
# compose file carries the digests, and the deploy's final status decides the exit code. Run by
# `pnpm --filter @enduva/tools test`.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
stubs="$(mktemp -d)"
trap 'rm -rf "$stubs"' EXIT
# Records each call's endpoint and body; answers the deployment list with $STUB_STATUS for the deploy's title, the
# queue with $STUB_QUEUE and the compose status with $STUB_COMPOSE.
cat >"$stubs/curl" <<'STUB'
#!/usr/bin/env bash
endpoint="$(printf '%s\n' "$@" | grep -o 'api/trpc/[a-zA-Z.]*' | sed 's|api/trpc/||')"
echo "$endpoint" >>"$STUB_DIR/calls"
case "$endpoint" in
  deployment.allByCompose)
    jq -n --arg t "$TITLE" --arg s "$STUB_STATUS" '{result: {data: {json: [{title: "old", status: "done"}, {title: $t, status: $s}]}}}' ;;
  deployment.queueList) jq -n --argjson q "${STUB_QUEUE:-[]}" '{result: {data: {json: $q}}}' ;;
  compose.one) jq -n --arg s "${STUB_COMPOSE:-done}" '{result: {data: {json: {composeStatus: $s}}}}' ;;
  *) cat >"$STUB_DIR/$endpoint.json" ;;
esac
STUB
chmod +x "$stubs/curl"

digest() { printf 'sha256:%064d' "$1"; }
jq -n --arg a "$(digest 1)" --arg w "$(digest 2)" --arg l "$(digest 3)" --arg t "$(digest 4)" \
  '{api: $a, web: $w, landing: $l, tiles: $t}' >"$stubs/ok.json"
jq -n --arg a "$(digest 1)" '{api: $a, web: "latest"}' >"$stubs/bad.json"
sha="$(printf '%064d' 7)"
jq -n --arg sha "$sha" '{baseline: [{version: "20260101000000", sha256: $sha}],
  migrations: {"20260101000000_a.sql": $sha, "20260102000000_b.sql": $sha}}' >"$stubs/receipt.json"
echo '{"baseline": []}' >"$stubs/no-migrations.json"
export STUB_DIR="$stubs" TITLE=t1 RECEIPT="$stubs/receipt.json" DOKPLOY_URL=https://dokploy.invalid DOKPLOY_API_KEY=k DOKPLOY_COMPOSE_ID=c1
export POLL_SECONDS=0 POLLS=3
run() { PATH="$stubs:$PATH" DIGESTS="$stubs/$1.json" STUB_STATUS="$2" "$root/deploy/scripts/deploy.sh" >/dev/null 2>&1; }

if run bad done || [ -e "$stubs/calls" ]; then
  echo 'FAIL a missing or tag-only digest must stop the deploy before any API call'
  exit 1
fi
echo 'ok   missing digest: nothing sent'

run ok done
# Read into a variable first: `jq … | grep -q` under pipefail fails whenever grep exits at its match while jq is still
# writing (SIGPIPE), which a longer compose file makes likely.
stored="$(jq -r .json.composeFile "$stubs/compose.update.json")"
if ! grep -q "enduva-web@$(digest 2)" <<<"$stored"; then
  echo 'FAIL the stored compose file lacks the web digest'
  exit 1
fi
if ! grep -qF "DB_MIGRATION_GATE: '$(jq -c '{baseline, migrations}' "$stubs/receipt.json")'" <<<"$stored"; then
  echo "FAIL the stored compose file lacks db-migrate's gate from the receipt"
  exit 1
fi
[ "$(jq -r .json.title "$stubs/compose.deploy.json")" = t1 ] || { echo 'FAIL deploy title'; exit 1; }
echo 'ok   compose file stored with the digests and the gate, deploy started and finished'


[ "$(grep -c '^compose.deploy$' "$stubs/calls")" = 1 ] || { echo 'FAIL the deploy must be queued exactly once'; exit 1; }

rm -f "$stubs"/calls "$stubs"/compose.*.json
if STUB_QUEUE='[{"data": {"composeId": "c1"}, "state": "waiting"}]' run ok done || [ -e "$stubs/compose.update.json" ]; then
  echo 'FAIL a queued earlier deployment must stop the deploy before the compose file changes'
  exit 1
fi
if STUB_COMPOSE=running run ok done || [ -e "$stubs/compose.update.json" ]; then
  echo 'FAIL a running earlier deployment must stop the deploy before the compose file changes'
  exit 1
fi
STUB_QUEUE='[{"data": {"composeId": "other"}, "state": "active"}]' run ok done
echo 'ok   earlier work on the compose blocks the deploy, other composes do not'

rm -f "$stubs"/calls "$stubs"/compose.*.json
if RECEIPT="$stubs/no-migrations.json" run ok done || [ -e "$stubs/compose.update.json" ]; then
  echo 'FAIL a receipt without a migration set must stop the deploy before the compose file changes'
  exit 1
fi
echo 'ok   receipt without a migration set: nothing stored'

if run ok error; then
  echo 'FAIL a failed Dokploy deploy must fail the script'
  exit 1
fi
echo 'ok   failed Dokploy deploy fails'
echo 'deploy test passed.'
