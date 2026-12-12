#!/usr/bin/env bash
# Builds vendor/hocuspocus-{common,provider,server}.tgz from a hocuspocus ref.
# The ref defaults to the commit pinned in vendor/SOURCE.json; set
# HOCUSPOCUS_REPO and HOCUSPOCUS_REF to build another one (a branch, a tag or a
# commit). With --checkout-only it stops after building the checkout in
# .cache/hocuspocus (used by scripts/upstream-test.sh).
set -euo pipefail

HARNESS="$(cd "$(dirname "$0")/.." && pwd)"
CHECKOUT="$HARNESS/.cache/hocuspocus"

# pnpm at the version pinned by packageManager (here and in the checkout),
# on PATH because upstream's scripts call `pnpm` themselves.
mkdir -p "$HARNESS/.cache/bin"
corepack enable --install-directory "$HARNESS/.cache/bin" pnpm
export PATH="$HARNESS/.cache/bin:$PATH"
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
REPO="${HOCUSPOCUS_REPO:-$(node -p "require('$HARNESS/vendor/SOURCE.json').repo")}"
REF="${HOCUSPOCUS_REF:-$(node -p "require('$HARNESS/vendor/SOURCE.json').sha")}"

mkdir -p "$CHECKOUT"
cd "$CHECKOUT"
if [ ! -d .git ]; then
	git init -q
fi
git fetch -q --depth 1 "$REPO" "$REF"
git checkout -q --detach FETCH_HEAD
git clean -q -fdx -e node_modules
echo "checkout: $(git rev-parse HEAD)"

pnpm install --frozen-lockfile
pnpm build:packages

if [ "${1:-}" = "--checkout-only" ]; then
	exit 0
fi

rm -rf "$HARNESS/.cache/packed"
rm -f "$HARNESS"/vendor/*.tgz
for name in common provider server; do
	pnpm -C "packages/$name" pack --pack-destination "$HARNESS/.cache/packed"
	mv "$HARNESS"/.cache/packed/hocuspocus-"$name"-*.tgz "$HARNESS/vendor/hocuspocus-$name.tgz"
done

for name in common provider server; do
	file="$HARNESS/vendor/hocuspocus-$name.tgz"
	if [ ! -f "$file" ]; then
		echo "missing $file" >&2
		exit 1
	fi
done
