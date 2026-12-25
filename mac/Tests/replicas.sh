#!/bin/bash
# Real command-line archive, restore and recovery against disposable Monet servers.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=./fixtures.sh
. Tests/fixtures.sh
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
build_test_cli "$out/monet"
swift tools/sample-gallery.swift "$out/gallery"
export MONET_TEST_CLI="$out/monet" MONET_TESTDATA="$out/gallery"
bun test --timeout 30000 Tests/replicas.test.ts
(cd ../app && bun test tests/server-e2e.test.ts)
bash Tests/integration.sh
bash Tests/integration-real.sh
