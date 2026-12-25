#!/bin/bash
# Called from the Monet mac directory. Keep command-line tests independent of
# app signing, the installed app, the system keychain and the Photos library.
build_test_cli() {
  local output=$1 file fw
  local sources=() frameworks=()
  # shellcheck source=../app.env
  . ./app.env
  while IFS= read -r file; do sources+=("$file"); done < <(find Sources -name '*.swift' | sort)
  for fw in $FRAMEWORKS; do frameworks+=(-framework "$fw"); done
  # shellcheck disable=SC2086
  swiftc $SWIFTC_FLAGS -o "$output" "${sources[@]}" "${frameworks[@]}" $LINK_FLAGS
}

prepare_test_data() {
  local work=$1
  BIN="${MONET_TEST_CLI:-$work/monet}"
  if [ -z "${MONET_TEST_CLI:-}" ]; then build_test_cli "$BIN"; fi
  TESTDATA="${MONET_TESTDATA:-$work/gallery}"
  if [ -z "${MONET_TESTDATA:-}" ]; then swift tools/sample-gallery.swift "$TESTDATA"; fi
  EXPECT=$(find "$TESTDATA" -type f \( -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.png' -o -iname '*.heic' \) ! -name '.*' | wc -l | tr -d ' ')
  if [ "$EXPECT" -eq 0 ]; then echo "Missing sample photos" >&2; return 1; fi
}

check_media_archive() {
  python3 - "$@" <<'PY'
import hashlib, json, sys
from pathlib import Path
archive, expected, first, second = sys.argv[1:]
root = Path(archive)
expected = int(expected)
a, b = json.loads(first), json.loads(second)
assert a['copied'] == expected and not a['failed'], a
assert b['copied'] == 0 and b['skipped'] == expected and not b['failed'], b
assert (root / '.monet/storage').is_file(), 'missing archive identity'
files = list(root.glob('[0-9][0-9][0-9][0-9]/[0-9][0-9]/*'))
assert len(files) == expected, (len(files), expected)
for path in files:
    assert path.is_file() and not path.is_symlink()
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    assert h.hexdigest() == path.stem, path.name
print(f'Verified {len(files)} archived originals and the disk marker')
PY
}
