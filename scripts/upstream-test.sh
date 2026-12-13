#!/usr/bin/env bash
# Runs upstream's own HTTP fallback and load-shaped tests, unchanged, at the
# hocuspocus ref in HOCUSPOCUS_REF (default: the commit pinned in
# vendor/SOURCE.json). Only the test files that exist at that ref run.
set -euo pipefail

HARNESS="$(cd "$(dirname "$0")/.." && pwd)"
CHECKOUT="$HARNESS/.cache/hocuspocus"

mkdir -p "$HARNESS/.cache/bin"
corepack enable --install-directory "$HARNESS/.cache/bin" pnpm
export PATH="$HARNESS/.cache/bin:$PATH"
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
REPO="${HOCUSPOCUS_REPO:-$(node -p "require('$HARNESS/vendor/SOURCE.json').repo")}"
REF="${HOCUSPOCUS_REF:-$(node -p "require('$HARNESS/vendor/SOURCE.json').sha")}"

if [[ "$REF" =~ ^[0-9a-f]{40}$ ]]; then
	WANT="$REF"
else
	WANT="$(git ls-remote "$REPO" "refs/heads/$REF" | cut -f1)"
fi

if [ ! -d "$CHECKOUT/node_modules" ] || [ "$(git -C "$CHECKOUT" rev-parse HEAD 2>/dev/null)" != "$WANT" ]; then
	bash "$HARNESS/scripts/vendor.sh" --checkout-only
fi

cd "$CHECKOUT"
FILES=()
for file in \
	tests/server/httpFallback.ts \
	tests/provider/httpTransports.ts \
	tests/provider/httpSlowLink.ts \
	tests/provider/httpBrowser.ts \
	tests/providerwebsocket/transports.ts \
	tests/server/destroy.ts \
	tests/server/onDestroy.ts \
	tests/server/destroyAfterFailedStore.ts \
	tests/server/onLoadDocument.ts; do
	if [ -f "$file" ]; then
		FILES+=("$file")
	fi
done
if [ "${#FILES[@]}" -eq 0 ]; then
	echo "none of upstream's fallback and shutdown test files exists at $REF" >&2
	exit 1
fi
pnpm exec ava "${FILES[@]}"
