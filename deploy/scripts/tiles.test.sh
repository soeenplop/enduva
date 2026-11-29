#!/usr/bin/env bash
# Tests for the tile proxy image (task 0.12f) against a local echo upstream instead of OpenFreeMap: the upstream
# request carries only Host and the fixed User-Agent, whatever the client sends; upstream URLs in JSON are rewritten
# to the public origin; Set-Cookie and third-party reporting headers never reach the client; a second request is
# served from the cache, whatever its query string; query strings, non-map paths and non-GET requests never reach
# the upstream. Run by the `image (tiles)` job (images.yml).
#
# Usage: deploy/scripts/tiles.test.sh <image>   (built with `docker build -f deploy/Dockerfile --target tiles .`)
set -euo pipefail
image="${1:?usage: tiles.test.sh <image>}"
# The echo upstream runs in a container too, so nothing listens on the host but the proxy's test port.
python_image=python:3.14.10-alpine@sha256:5862d971d1f0ae26b258cefa4e893556b1d3aba81bd2ff30888704ad378bab67
work="$(mktemp -d)"
run="enduva-tiles-test-$$"
port=18081
cleanup() {
  docker rm -f "$run-proxy" "$run-echo" >/dev/null 2>&1 || true
  docker network rm "$run" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

# Echo upstream: appends each request's headers as one JSON line to /tmp/requests.jsonl and answers with a
# style-like body that names its own origin, plus headers the proxy must drop.
echo_py="$(cat <<'PY'
import http.server, json
class Echo(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        with open('/tmp/requests.jsonl', 'a') as f:
            f.write(json.dumps({'path': self.path, 'headers': dict(self.headers)}) + '\n')
        body = json.dumps({'glyphs': 'http://echo:8000/fonts/{fontstack}/{range}.pbf'}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'max-age=60')
        self.send_header('Set-Cookie', 'tracker=1')
        self.send_header('NEL', '{"report_to":"x"}')
        self.send_header('Report-To', '{"group":"x"}')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *args):
        pass
open('/tmp/requests.jsonl', 'w').close()
http.server.ThreadingHTTPServer(('0.0.0.0', 8000), Echo).serve_forever()
PY
)"
docker pull -q "$python_image" >/dev/null
docker network create "$run" >/dev/null
docker run -d --name "$run-echo" --network "$run" --network-alias echo "$python_image" python -I -c "$echo_py" >/dev/null
public=http://tiles.example.test
docker run -d --name "$run-proxy" --network "$run" -p "127.0.0.1:$port:8080" \
  -e TILES_UPSTREAM=http://echo:8000 -e TILES_PUBLIC_ORIGIN="$public" "$image" >/dev/null
requests() { docker exec "$run-echo" cat /tmp/requests.jsonl 2>/dev/null; }
# Both up: the proxy answers its health check and the echo upstream has created its log.
for _ in $(seq 1 30); do
  curl -fsS -o /dev/null "http://127.0.0.1:$port/healthz" 2>/dev/null && requests >/dev/null && break
  sleep 1
done
count() { requests | wc -l | tr -d ' '; }

fail() {
  echo "FAIL $1"
  docker logs "$run-proxy" 2>&1 | tail -20
  exit 1
}
request() {
  curl -sS -D "$work/headers" -o "$work/body" "http://127.0.0.1:$port/styles/test?$1" \
    -H 'Cookie: session=secret' -H 'Referer: https://app.enduva.de/activities/42' \
    -H 'User-Agent: Mozilla/5.0 (Macintosh) Personal/1.0' -H 'X-Forwarded-For: 203.0.113.7' \
    -H 'X-Real-IP: 203.0.113.7' -H 'Forwarded: for=203.0.113.7' -H 'X-Forwarded-Host: app.enduva.de' \
    -H 'Origin: https://app.enduva.de' -H 'Authorization: Bearer secret' -H 'Accept-Language: de-DE' \
    -H 'DNT: 1' -H 'X-Request-Id: abc'
}

request 'session=secret'
[ "$(count)" = 1 ] || fail 'the first request must reach the upstream once'
sent="$(requests | jq -c '.headers | keys | map(ascii_downcase) | sort')"
[ "$sent" = '["host","user-agent"]' ] || fail "the upstream request may carry only Host and User-Agent, got $sent"
[ "$(requests | jq -r '.headers["User-Agent"]')" = enduva-tile-proxy ] || fail 'fixed User-Agent'
[ "$(requests | jq -r .headers.Host)" = echo:8000 ] || fail 'upstream Host'
[ "$(requests | jq -r .path)" = /styles/test ] || fail "the query string must not reach the upstream: $(requests)"
echo 'ok   upstream request carries only Host and the fixed User-Agent, no query string'

grep -qF "\"$public/fonts/" "$work/body" || fail "upstream URLs must be rewritten to $public: $(cat "$work/body")"
! grep -qF echo:8000 "$work/body" || fail 'the upstream origin must not reach the client'
echo 'ok   upstream URLs rewritten to the public origin'

if grep -qiE '^(set-cookie|nel|report-to):' "$work/headers"; then
  fail "Set-Cookie, NEL and Report-To must not reach the client: $(cat "$work/headers")"
fi
grep -qi '^access-control-allow-origin: \*' "$work/headers" || fail 'CORS header missing'
echo 'ok   no cookies or reporting headers to the client, CORS open'

request 'other=1'
[ "$(count)" = 1 ] || fail 'the second request must come from the cache'
grep -qi '^x-cache-status: HIT' "$work/headers" || fail 'cache status HIT expected'
echo 'ok   second request served from the cache, the query string ignored'

status="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$port/styles/other")"
[ "$status" = 403 ] || fail "POST must be refused, got $status"
[ "$(count)" = 1 ] || fail 'a refused request must not reach the upstream'
echo 'ok   non-GET refused without an upstream request'

for path in /admin /styles/a/b /planet/x/1/2/3.pbf/../../etc /fonts/a/b.pbf; do
  status="$(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port$path")"
  [ "$status" = 404 ] || fail "$path must be 404, got $status"
done
[ "$(count)" = 1 ] || fail 'a non-map path must not reach the upstream'
curl -fsS -o /dev/null "http://127.0.0.1:$port/fonts/Noto%20Sans%20Regular/0-255.pbf?x=1"
[ "$(requests | tail -1 | jq -r .path)" = /fonts/Noto%20Sans%20Regular/0-255.pbf ] || fail "glyph path: $(requests)"
echo 'ok   only map paths are forwarded, glyph paths stay encoded'
