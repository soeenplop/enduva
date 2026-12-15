#!/usr/bin/env bash
# Self-test of tools/check-migrations-immutable.sh in a throwaway repository (pnpm --filter @enduva/tools test).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(mktemp -d)"
trap 'rm -rf "$repo"' EXIT
g() { git -C "$repo" -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false "$@"; }
check() { "$repo/tools/check-migrations-immutable.sh" base >/dev/null 2>&1; }
run() {
  if [ "$2" = pass ]; then check || { echo "FAIL $1"; exit 1; }; else ! check || { echo "FAIL $1"; exit 1; }; fi
  echo "ok   $1"
}

g init -q -b main
mkdir -p "$repo/tools" "$repo/db/migrations"
cp "$here/check-migrations-immutable.sh" "$repo/tools/"
echo 'select 1;' >"$repo/db/migrations/20260101000000_one.sql"
echo 'select 2;' >"$repo/db/migrations/20260102000000_two.sql"
g add -A && g commit -qm base && g tag base

echo 'select 3;' >"$repo/db/migrations/20260103000000_three.sql"
g add -A && g commit -qm add
run 'a new migration passes' pass

echo 'select 22;' >"$repo/db/migrations/20260102000000_two.sql"
g add -A && g commit -qm edit
run 'an edited merged migration fails' fail

echo '20260101000000_one.sql failed in production (#1)' >"$repo/db/migrations/replaced.txt"
g add -A && g commit -qm 'list another file'
run 'listing another file does not allow the edit' fail

echo '20260102000000_two.sql failed in production (#2)' >>"$repo/db/migrations/replaced.txt"
g add -A && g commit -qm 'list it'
run 'an edit listed in replaced.txt passes' pass

g rm -q "$repo/db/migrations/20260101000000_one.sql" && g commit -qm 'remove one'
run 'removing a file listed by this change passes' pass

g reset -q --hard base
echo '20260102000000_two.sql' >"$repo/db/migrations/replaced.txt"
g add -A && g commit -qm 'listed on main'
g tag -f base >/dev/null
echo 'select 222;' >"$repo/db/migrations/20260102000000_two.sql"
g add -A && g commit -qm 'edit again'
run 'a file listed earlier can not change again' fail
echo '20260102000000_two.sql failed twice' >"$repo/db/migrations/replaced.txt"
g add -A && g commit -qm 'reword its line'
run 'rewording an earlier entry does not allow another change' fail
echo 'check-migrations-immutable test passed.'
