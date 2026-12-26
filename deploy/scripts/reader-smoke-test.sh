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
docker run -d --init --name "$name" --network none "$image" >/dev/null
docker cp apps/web/public/demo-plates "$name":/tmp/samples >/dev/null
docker exec -i "$name" python - <<'PY'
import json, sys, time, urllib.request

base = "http://127.0.0.1:8090"
for _ in range(90):
    try:
        print("reader is ready:", json.load(urllib.request.urlopen(base + "/health", timeout=3))["engine"])
        break
    except OSError:
        time.sleep(1)
else:
    sys.exit("the reader did not become ready")

labels = json.load(open("/tmp/samples/labels.json"))
right = 0
for s in labels:
    photo = open("/tmp/samples/" + s["file"], "rb").read()
    found = json.load(urllib.request.urlopen(urllib.request.Request(base + "/read", data=photo), timeout=60))["candidates"]
    ok = bool(found) and found[0]["text"] == s["text"]
    right += ok
    print("ok  " if ok else "MISS", s["file"], s["tier"])
print(f"{right} of {len(labels)} sample photos read correctly")
# The samples are easy and medium photos; the accuracy bar for those is 90% (docs/reader-accuracy.md).
sys.exit(0 if right >= 0.9 * len(labels) else "too few photos were read correctly")
PY
echo "READER SMOKE TEST PASSED: $image"
