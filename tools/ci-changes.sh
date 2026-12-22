#!/usr/bin/env bash
# Decides which CI jobs a pull request needs (ci.yml and images.yml, job `changes`). Prints `key=value` lines for
# $GITHUB_OUTPUT. Every value is `true` or `false`, and anything that can't be decided safely is `true`:
#
#   full      the change touches the shared setup (lockfile, root config, CI files) or the API's generation inputs
#             (the generated TypeScript and Swift clients): no `--affected`, run everything
#   apple     the Apple jobs read something that changed
#   db        supabase-bootstrap: the SQL (db/), the db package or the immutability check changed
#   e2e_web   the web e2e (sign-in against the local Supabase stack and the built API)
#   e2e_landing  the landing's reflow e2e
#   image_<name>  images.yml: the image for deploy/Dockerfile target <name> (api, web, landing, tiles)
#
# Packages count as changed when Turbo says they are affected (their own files or a workspace dependency changed,
# TURBO_SCM_BASE..TURBO_SCM_HEAD). Files outside the packages that a job reads are listed below by path.
#
# The flags are printed only after every decision succeeded, all at once; the workflow also checks that each key is
# there. A failure or an incomplete result makes the workflow run everything.
#
# Usage: tools/ci-changes.sh <base> <head>   (a pull request's merge commit: HEAD^1 HEAD)
#        tools/ci-changes.sh --all           (pushes to main: everything true)
set -euo pipefail

keys=(full apple db e2e_web e2e_landing image_api image_web image_landing image_tiles)

all() {
  for key in "${keys[@]}"; do echo "$key=true"; done
}

if [ "${1:-}" = --all ]; then
  all
  exit 0
fi
base=$1
head=$2

# NUL-delimited, unquoted paths. Without rename detection a rename shows up as a deletion of the old path and an
# addition of the new one, so a file moved out of a watched directory still counts for that directory.
# The diff goes to a file first: a process substitution would drop git's exit status, and a failed diff must stop
# the script (set -e) so that CI runs everything instead of trusting an empty list.
diff_file=$(mktemp)
trap 'rm -f "$diff_file"' EXIT
git diff --name-only --no-renames -z "$base" "$head" >"$diff_file"
files=()
while IFS= read -r -d '' file; do files+=("$file"); done <"$diff_file"
printf 'Changed files:\n' >&2
printf '  %s\n' "${files[@]}" >&2

# True if a changed file is one of the paths or below one of them.
touches() {
  local path file
  for path in "$@"; do
    for file in "${files[@]}"; do
      case $file in "$path" | "$path"/*) return 0 ;; esac
    done
  done
  return 1
}

# Shared setup: a change here can affect any job (a lockfile update can change any package's runtime), so
# everything runs.
if touches pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json .gitattributes packages/config \
  .github/actions .github/workflows/ci.yml .github/workflows/images.yml tools/ci-changes.sh; then
  echo 'Shared setup changed: running everything.' >&2
  all
  exit 0
fi

# Turbo's own binary reads the workspace without node_modules; the version is the one package.json pins.
turbo_version=$(node -p "require('./package.json').devDependencies.turbo")
affected=$(TURBO_SCM_BASE=$base TURBO_SCM_HEAD=$head npx --yes "turbo@$turbo_version" ls --affected --output=json \
  | node -e 'let d = ""; process.stdin.on("data", (c) => (d += c)).on("end", () =>
      console.log(JSON.parse(d).packages.items.map((p) => p.name).join(" ")))')
printf 'Affected packages: %s\n\n' "${affected:-none}" >&2

# True if one of the packages is affected.
affects() {
  local name
  for name in "$@"; do
    case " $affected " in *" $name "*) return 0 ;; esac
  done
  return 1
}

out=()
flag() {
  if "${@:2}"; then out+=("$1=true"); else out+=("$1=false"); fi
}

docker_common=(deploy/Dockerfile .dockerignore)

# The API's generation inputs: the OpenAPI spec is generated from them, and the TypeScript client (Turbo task edge
# @enduva/api-client#generate -> @enduva/api#generate, not a package dependency) and the Swift client from the spec.
# Their drift checks need the full build and the Apple jobs.
if affects @enduva/api @enduva/contracts || touches apps/api/openapi.json; then
  echo 'API generation inputs changed: running everything.' >&2
  all
  exit 0
fi

out+=(full=false)
# The Apple app and its scripts, the API spec the Swift client is generated from, the brand icons scripts/lint.sh
# compares, the tokens the Apple colors are generated from.
flag apple touches apps/apple apps/api/openapi.json assets/brand/final \
  packages/ui/src/tokens.ts packages/ui/generate-apple-colors.mjs
db() { affects @enduva/db || touches db packages/db tools/check-migrations-immutable.sh tools/storage-buckets.mjs; }
flag db db
web_e2e() { affects @enduva/web @enduva/api @enduva/db || touches supabase db tools/storage-buckets.mjs; }
flag e2e_web web_e2e
# The landing build also copies the brand files from assets/brand/final/web.
landing() { affects @enduva/landing || touches assets/brand/final/web; }
flag e2e_landing landing
api_image() { affects @enduva/api || touches "${docker_common[@]}"; }
flag image_api api_image
web_image() { affects @enduva/web || touches "${docker_common[@]}"; }
flag image_web web_image
landing_image() { landing || touches "${docker_common[@]}" deploy/landing.nginx.conf; }
flag image_landing landing_image
flag image_tiles touches "${docker_common[@]}" deploy/tiles.nginx.conf.template deploy/scripts/tiles.test.sh

printf '%s\n' "${out[@]}"
