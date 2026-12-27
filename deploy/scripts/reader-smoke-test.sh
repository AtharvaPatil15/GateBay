#!/bin/sh
# Proves a plate reader image works: it starts with no internet, becomes healthy, and reads the demo's own sample photos.
# Publishes no ports and removes the container it started.
# Usage, from the repository root: sh deploy/scripts/reader-smoke-test.sh IMAGE
set -eu
image="${1:?usage: reader-smoke-test.sh IMAGE}"
name="${SMOKE_NAME:-gatebay-reader-smoke}"

clean() {
  code=$?
  [ "$code" -eq 0 ] || docker logs --tail 40 "$name" 2>&1 || true
  docker rm -f "$name" >/dev/null 2>&1 || true
  exit "$code"
}
trap clean EXIT

# In production the reader is on an internal network, so a model that is only fetched at start would fail there too.
# It listens on every address in its container, so it does not start without a secret.
docker run -d --init --name "$name" --network none -e READER_SECRET="smoke-test-only-$(date +%s)-0123456789abcdef" "$image" >/dev/null
docker cp apps/web/public/demo-plates "$name":/tmp/samples >/dev/null
docker exec -i "$name" python - <<'PY'
import json, os, sys, time, urllib.error, urllib.request

base = "http://127.0.0.1:8090"
for _ in range(90):
    try:
        print("reader is ready:", json.load(urllib.request.urlopen(base + "/health", timeout=3))["engine"])
        break
    except OSError:
        time.sleep(1)
else:
    sys.exit("the reader did not become ready")

def read(photo, secret):
    ask = urllib.request.Request(base + "/read", data=photo, headers={"X-Reader-Secret": secret})
    return json.load(urllib.request.urlopen(ask, timeout=60))["candidates"]

try:
    read(b"x", "wrong")
    sys.exit("the reader answered a request with the wrong secret")
except urllib.error.HTTPError as e:
    if e.code != 401:
        raise
print("a wrong secret is refused")

labels = json.load(open("/tmp/samples/labels.json"))
right = 0
for s in labels:
    photo = open("/tmp/samples/" + s["file"], "rb").read()
    found = read(photo, os.environ["READER_SECRET"])
    ok = bool(found) and found[0]["text"] == s["text"]
    right += ok
    print("ok  " if ok else "MISS", s["file"], s["tier"])
print(f"{right} of {len(labels)} sample photos read correctly")
# The samples are easy and medium photos; the accuracy bar for those is 90% (docs/reader-accuracy.md).
sys.exit(0 if right >= 0.9 * len(labels) else "too few photos were read correctly")
PY
echo "READER SMOKE TEST PASSED: $image"
