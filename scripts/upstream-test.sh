#!/usr/bin/env bash
# Runs upstream's own HTTP fallback and load-shaped tests, unchanged, at the
# commit pinned in vendor/SOURCE.json.
set -euo pipefail

HARNESS="$(cd "$(dirname "$0")/.." && pwd)"
CHECKOUT="$HARNESS/.cache/hocuspocus"

mkdir -p "$HARNESS/.cache/bin"
corepack enable --install-directory "$HARNESS/.cache/bin" pnpm
export PATH="$HARNESS/.cache/bin:$PATH"
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
SHA="$(node -p "require('$HARNESS/vendor/SOURCE.json').sha")"

if [ ! -d "$CHECKOUT/node_modules" ] || [ "$(git -C "$CHECKOUT" rev-parse HEAD 2>/dev/null)" != "$SHA" ]; then
	bash "$HARNESS/scripts/vendor.sh" --checkout-only
fi

cd "$CHECKOUT"
pnpm exec ava \
	tests/server/httpFallback.ts \
	tests/provider/httpTransports.ts \
	tests/provider/httpSlowLink.ts \
	tests/provider/httpBrowser.ts \
	tests/providerwebsocket/transports.ts \
	tests/server/destroy.ts \
	tests/server/onDestroy.ts \
	tests/server/destroyAfterFailedStore.ts \
	tests/server/onLoadDocument.ts
