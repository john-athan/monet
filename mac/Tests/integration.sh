#!/bin/bash
# End to end against a local server on 127.0.0.1: pairing, folder sync, 409 resume, OCR, second copy.
# SERVER=real selects the disposable full Monet server instead of the local test double.
# Never touches the Keychain (the headless commands keep the token in the temp home), never the Photos
# library, and only uploads the test data folder plus a generated file.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${SERVER:-mock}" = real ]; then exec bash Tests/integration-real.sh; fi
PORT="${PORT:-0}"
WORK="$(mktemp -d)"
cleanup() {
  if [ -n "${SRV:-}" ]; then kill "$SRV" 2>/dev/null || true; wait "$SRV" || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT
# shellcheck source=./fixtures.sh
. Tests/fixtures.sh
prepare_test_data "$WORK"
CODE=ABCD2345
python3 Tests/mock_server.py "$PORT" "$WORK/srv" & SRV=$!
for _ in {1..50}; do [ -s "$WORK/srv/port" ] && break; sleep 0.2; done
BASE="http://127.0.0.1:$(cat "$WORK/srv/port")"
curl -fs "$BASE/healthz" >/dev/null

# A 40 MiB file: three chunks. Its first 16 MiB are put on the server by hand first, so the agent's
# first request (offset 0) gets a 409 with the server's offset and has to resume from it.
mkdir -p "$WORK/big"
head -c 41943040 /dev/urandom > "$WORK/big/clip.mp4"
BIGSHA=$(shasum -a 256 "$WORK/big/clip.mp4" | cut -d' ' -f1)
sleep 4   # the agent skips files touched in the last 3 seconds (still being written)
echo "== pair + first sync ($EXPECT test photos + 1 big file)"
# pair first, with an empty folder list, so the manual partial upload below can use the token
HOME1="$WORK/home1"; mkdir -p "$HOME1"
"$BIN" sync --home "$HOME1" --server "$BASE" --code "$CODE" --ocr-seconds 1 >/dev/null
TOKEN=$(cat "$HOME1/token")
head -c 16777216 "$WORK/big/clip.mp4" | curl -fs -X PUT -H "Authorization: Bearer $TOKEN" --data-binary @- \
  "$BASE/api/upload/$BIGSHA?offset=0&total=41943040&name=clip.mp4&mtime=1&source=mac" >/dev/null
OUT=$("$BIN" sync --home "$HOME1" --server "$BASE" --folder "$TESTDATA" --folder "$WORK/big" --ocr-seconds 90)
echo "$OUT"
STATE=$(curl -fs "$BASE/_test/state")
echo "$STATE" | python3 -c "
import json,sys
s=json.load(sys.stdin); o=json.loads('''$OUT''')
exp=$EXPECT+1
assert o['files']==exp, ('files',o['files'],exp)
assert o['uploaded']==exp, ('uploaded',o['uploaded'],exp)
assert o['failed']==0, o
assert s['items']==exp, ('items on server',s['items'])
assert any(l.startswith('409') for l in s['log']), 'no 409 resume happened'
assert len(s['ocr'])==$EXPECT, ('ocr posted',len(s['ocr']))
shots=[t for t in s['ocr'].values() if len(t)>20]
print('server items:',s['items'],'| ocr texts:',len(s['ocr']),'| with text >20 chars:',len(shots))
print('409 lines:',[l for l in s['log'] if l.startswith('409')])
"
echo "== second run, same home: nothing hashed, nothing uploaded"
"$BIN" sync --home "$HOME1" --server "$BASE" --folder "$TESTDATA" --folder "$WORK/big" --ocr-seconds 1 | tee "$WORK/run2.json"
python3 -c "
import json; o=json.load(open('$WORK/run2.json')); assert o['hashed']==0 and o['uploaded']==0 and o['alreadyThere']==o['files'], o"
echo "== fresh home (state lost), OCR text again via /media/id/l"
curl -fs "$BASE/_test/reset-ocr" >/dev/null
HOME2="$WORK/home2"; mkdir -p "$HOME2"; cp "$HOME1/token" "$HOME2/token"
"$BIN" sync --home "$HOME2" --server "$BASE" --folder "$TESTDATA" --ocr-seconds 60 | tee "$WORK/run3.json"
python3 -c "
import json; o=json.load(open('$WORK/run3.json')); assert o['uploaded']==0 and o['ocrPosted']==$EXPECT, o"
echo "== second copy"
# a missing target (disk not connected) must fail and must not create the folder
if "$BIN" archive --home "$HOME1" --server "$BASE" --dir "$WORK/archive" 2>/dev/null; then echo "archive wrote to a missing folder"; exit 1; fi
[ ! -e "$WORK/archive" ] && echo "missing archive folder: refused, not created"
mkdir -p "$WORK/archive"
A1=$("$BIN" archive --home "$HOME1" --server "$BASE" --dir "$WORK/archive"); echo "$A1"
A2=$("$BIN" archive --home "$HOME1" --server "$BASE" --dir "$WORK/archive"); echo "$A2"
check_media_archive "$WORK/archive" "$((EXPECT+1))" "$A1" "$A2"
echo "integration ok"
