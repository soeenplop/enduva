#!/usr/bin/env bash
# Merged migrations are immutable (06-deployment.md, "Production requires a receipt"). The isolated verifier replays
# production's applied history from the migration files in the checkout, and production only stores which versions
# ran, so an edited, renamed or deleted migration would be verified as something production never got. Fails if this
# branch modified, renamed or deleted a migration file that is on the base (main) since they diverged. Needs the
# history back to the merge base. Run by the `supabase-bootstrap` CI job.
#
# Usage: tools/check-migrations-immutable.sh <base commit, e.g. FETCH_HEAD after `git fetch origin main`>
set -euo pipefail
base="${1:?base commit is required}"
cd "$(dirname "$0")/.."

changes="$(git diff --name-status --diff-filter=DMR "$base...HEAD" -- supabase/migrations/ | grep '\.sql' || true)"
if [ -n "$changes" ]; then
  echo "::error::Migrations already on main must not change, move or go away. Add a new migration instead:"
  echo "$changes"
  exit 1
fi
echo 'Merged migrations are unchanged.'
