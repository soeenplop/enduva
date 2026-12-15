#!/usr/bin/env bash
# Merged migrations are immutable (06-deployment.md, "Production requires a receipt"). The isolated verifier replays
# production's applied history from the migration files in the checkout, and production only stores which versions
# ran, so an edited, renamed, deleted or retyped (e.g. symlinked) migration would be verified as something production
# never got. Fails on any change to a migration file on the base (main) other than adding a new one. Needs the
# history back to the merge base. Run by the `supabase-bootstrap` CI job.
#
# One exception: a merged file that production never applied, because it failed there (docs/runbooks/deploy.md →
# A migration fails in production), may be fixed or removed in the PR that adds its file name as a new line to
# db/migrations/replaced.txt. If production had applied it after all, `db-migrate` refuses the changed checksum.
#
# Usage: tools/check-migrations-immutable.sh <base commit, e.g. FETCH_HEAD after `git fetch origin main`>
set -euo pipefail
base="${1:?base commit is required}"
cd "$(dirname "$0")/.."

# File names this change adds to the list of replaced, never-applied migrations: in the list now, not on the base.
# One exception per file: a name already listed on the base can't be used again by editing its line.
names() { sed -nE 's/^([0-9]{14}_[a-z0-9_]+\.sql)([[:space:]].*)?$/\1/p' | sort -u; }
listed_now="$(git show HEAD:db/migrations/replaced.txt 2>/dev/null | names || true)"
listed_before="$(git show "$(git merge-base "$base" HEAD)":db/migrations/replaced.txt 2>/dev/null | names || true)"
replaced="$(comm -23 <(printf '%s\n' "$listed_now") <(printf '%s\n' "$listed_before"))"
changes="$(git diff --name-status --no-renames --diff-filter=a "$base...HEAD" -- db/migrations/ | grep '\.sql' || true)"
refused=''
while IFS= read -r change; do
  [ -n "$change" ] || continue
  file="$(basename "$(cut -f2 <<<"$change")")"
  if grep -qxF "$file" <<<"$replaced"; then
    echo "Replaced, never applied in production (db/migrations/replaced.txt): $change"
  else
    refused+="$change"$'\n'
  fi
done <<<"$changes"
if [ -n "$refused" ]; then
  echo "::error::Migrations already on main must not change, move or go away. Add a new migration instead:"
  printf '%s' "$refused"
  exit 1
fi
echo 'Merged migrations are unchanged.'
