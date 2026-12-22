#!/usr/bin/env bash
# Isolated candidate verifier (task 0.12c; 06-deployment.md, "Candidate verifier"; ADR-0010). In CI, never against a
# hosted project or with a production credential:
#
#   1. a fresh application database (db/compose.yaml) gets exactly the migrations production has applied (BASELINE);
#   2. the candidate's own `db-migrate` (API image, deploy/compose.yaml) applies the rest under the gate the production
#      deploy renders, next to a local Supabase stack for Auth and Storage; the API and the worker start by digest;
#   3. the seeds load and the database's integration suites (roles, RLS, cross-tenant) run against the result;
#   4. one backup is taken with the production backup script and read back;
#   5. the smoke tests run.
#
# Only if all of that passes does it write the production receipt (tools/receipt-gate.mjs) that authorises the
# production deploy of this SHA.
#
# Usage: SHA=<commit> DIGESTS=<json file> BASELINE=<json file: [{"version", "sha256"}], [] before the first deploy> \
#          RECEIPT=<output file> deploy/scripts/verify-candidate.sh
set -euo pipefail
: "${SHA:?SHA is not set}" "${DIGESTS:?DIGESTS is not set}" "${BASELINE:?BASELINE is not set}"
: "${RECEIPT:?RECEIPT is not set}"
cd "$(dirname "$0")/../.."
registry="${IMAGE_REGISTRY:-ghcr.io/soeenplop}"
local_db="postgresql://postgres:enduva-local-postgres@127.0.0.1:${ENDUVA_DB_PORT:-54340}/enduva"
postgres_image="$(sed -nE "s/^    image: '(postgres:[^']+)'$/\1/p" db/compose.yaml)"

# db-migrate's gate, exactly as the production deploy renders it. Fails if this SHA doesn't contain production's
# history unchanged (it is behind production, or an applied file was edited).
gate="$(node tools/receipt-gate.mjs --gate --baseline "$BASELINE")"

# Production's history only, with this checkout's bootstrap (roles aren't versioned; db-migrate re-runs it anyway).
held="$(mktemp -d)"
trap 'rm -rf "$held"' EXIT
mkdir "$held/migrations"
cp db/bootstrap.sql "$held/"
for version in $(jq -r '.[].version' "$BASELINE"); do
  cp db/migrations/"${version}"_*.sql "$held/migrations/"
done
echo "Replaying the production history: $(jq length "$BASELINE") migration(s)."
docker compose -f db/compose.yaml up --detach --wait
node packages/db/scripts/db.mjs migrate "$held"
node packages/db/scripts/db.mjs supabase

image() { echo "$registry/enduva-$1@$(jq -r --arg image "$1" '.[$image]' "$DIGESTS")"; }
status="$(supabase status -o json)"
# Standalone assignments with `jq -e`, so a missing key stops the script (`set -e`) instead of passing `null`.
ENDUVA_AUTH_PUBLISHABLE_KEY="$(jq -er .PUBLISHABLE_KEY <<<"$status")"
AUTH_SECRET_KEY="$(jq -er .SECRET_KEY <<<"$status")"
API_IMAGE="$(image api)"
WEB_IMAGE="$(image web)"
LANDING_IMAGE="$(image landing)"
TILES_IMAGE="$(image tiles)"
DB_MIGRATION_GATE="$gate"
export ENDUVA_AUTH_PUBLISHABLE_KEY AUTH_SECRET_KEY API_IMAGE WEB_IMAGE LANDING_IMAGE TILES_IMAGE DB_MIGRATION_GATE
since="$(psql "$local_db" -Atc 'select now()')"
# The API and the worker wait for db-migrate, which applies the candidate's migrations; a failure stops `up`. No
# `--wait`: the worker and auth-forward have no healthcheck. smoke.sh polls every service until it answers.
echo 'Applying the candidate migrations with its db-migrate.'
if ! docker compose -f deploy/compose.yaml up --no-build --quiet-pull --detach; then
  docker compose -f deploy/compose.yaml logs db-migrate >&2
  exit 1
fi
docker compose -f deploy/compose.yaml logs db-migrate

node packages/db/scripts/db.mjs seed
pnpm --filter @enduva/db test:integration

echo 'One backup with the production script, read back.'
docker compose -f deploy/compose.yaml run --rm -e BACKUP_ONCE=1 db-backup
# The newest dump by name (its timestamp), its table of contents read with the same Postgres image.
dump="$(find deploy/.backups -name 'enduva-*.dump' -exec basename {} \; | sort | tail -n 1)"
contents="$(docker run --rm -v "$PWD/deploy/.backups:/backups:ro" "$postgres_image" pg_restore --list "/backups/$dump")"
grep -q 'TABLE DATA privacy_log events' <<<"$contents"
echo "ok   backup $dump holds the privacy log"

API_URL=http://127.0.0.1:3000 WEB_URL=http://127.0.0.1:3001 LANDING_URL=http://127.0.0.1:3002 \
  TILES_URL=http://127.0.0.1:3003 DB_URL="$local_db" SINCE="$since" deploy/scripts/smoke.sh

node tools/receipt-gate.mjs --write "$RECEIPT" --sha "$SHA" --digests "$DIGESTS" --baseline "$BASELINE"
