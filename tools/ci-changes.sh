#!/usr/bin/env bash
# Decides which CI jobs a pull request needs (ci.yml and images.yml, job `changes`). Prints `key=value` lines for
# $GITHUB_OUTPUT. Every value is `true` or `false`, and anything that can't be decided safely is `true`:
#
#   full      the change touches the shared setup (lockfile, root config, CI files): no `--affected`, run everything
#   apple     the Apple jobs read something that changed
#   db        supabase-bootstrap: migrations, the db package or the immutability check changed
#   e2e_web   the web e2e (sign-in against the local Supabase stack and the built API)
#   e2e_landing  the landing's reflow e2e
#   image_<name>  images.yml: the image for deploy/Dockerfile target <name> (api, web, landing, tiles)
#
# Packages count as changed when Turbo says they are affected (their own files or a workspace dependency changed,
# TURBO_SCM_BASE..TURBO_SCM_HEAD). Files outside the packages that a job reads are listed below by path.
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

files=$(git diff --name-only "$base" "$head")
printf 'Changed files:\n%s\n\n' "$files" >&2

# True if a changed file is one of the paths or below one of them.
touches() {
  local path file
  for path in "$@"; do
    while IFS= read -r file; do
      case $file in "$path" | "$path"/*) return 0 ;; esac
    done <<< "$files"
  done
  return 1
}

# Shared setup: a change here can affect any job, so everything runs. The lockfile is not on the list: Turbo maps
# its changes to the packages whose dependencies changed (and every job installs from it, so a broken one fails).
if touches pnpm-workspace.yaml package.json turbo.json .gitattributes packages/config \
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

flag() {
  if "${@:2}"; then echo "$1=true"; else echo "$1=false"; fi
}

docker_common=(deploy/Dockerfile .dockerignore)

echo full=false
# The Apple app and its scripts, the API spec the Swift client is generated from, the brand icons scripts/lint.sh
# compares, the tokens the Apple colors are generated from.
flag apple touches apps/apple apps/api/openapi.json assets/brand/final \
  packages/ui/src/tokens.ts packages/ui/generate-apple-colors.mjs
flag db touches supabase packages/db tools/check-migrations-immutable.sh
web_e2e() { affects @enduva/web @enduva/api || touches supabase; }
flag e2e_web web_e2e
flag e2e_landing affects @enduva/landing
api_image() { affects @enduva/api || touches "${docker_common[@]}" tools/check-docker-context.sh; }
flag image_api api_image
web_image() { affects @enduva/web || touches "${docker_common[@]}"; }
flag image_web web_image
# The landing build also copies the brand files from assets/brand/final/web.
landing_image() { affects @enduva/landing || touches "${docker_common[@]}" deploy/landing.nginx.conf assets/brand/final/web; }
flag image_landing landing_image
flag image_tiles touches "${docker_common[@]}" deploy/tiles.nginx.conf.template deploy/scripts/tiles.test.sh
