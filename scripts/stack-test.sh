#!/usr/bin/env bash
# Walk the layers of stack.json, bottom first. Each layer is vendored from its
# ref, brought up in docker, run through every tier up to its own, then through
# hocuspocus' own ava suite. Writes and prints artifacts/stack-report.md.
#
# Usage: scripts/stack-test.sh [substring…]   (no substring: every layer)
#   STACK_REPO overrides the repo of stack.json, e.g. file:///path/to/clone.
set -euo pipefail

cd "$(dirname "$0")/.."

TIERS=(baseline wire shutdown transport fallback)
REPORT=artifacts/stack-report.md

if [ -n "$(git status --porcelain -- vendor pnpm-lock.yaml)" ]; then
	echo "stack:test refuses to start: vendor/ or pnpm-lock.yaml has uncommitted changes" >&2
	exit 2
fi

cleanup() {
	docker compose down -v >/dev/null 2>&1 || true
	git checkout -- vendor pnpm-lock.yaml || true
	corepack pnpm install --frozen-lockfile >/dev/null || true
}
trap cleanup EXIT

tier_rank() {
	local index
	for index in "${!TIERS[@]}"; do
		if [ "${TIERS[$index]}" = "$1" ]; then
			echo "$index"
		fi
	done
}

STACK_REPO_DEFAULT=$(jq -r '.repo' stack.json)
export HOCUSPOCUS_REPO="${STACK_REPO:-$STACK_REPO_DEFAULT}"

mkdir -p artifacts
ROWS=()
failed=0

while IFS=$'\t' read -r -u 3 ref tier; do
	if [ "$#" -gt 0 ]; then
		matched=0
		for arg in "$@"; do
			if [[ "$ref" == *"$arg"* ]]; then
				matched=1
			fi
		done
		if [ "$matched" -eq 0 ]; then
			continue
		fi
	fi

	export HOCUSPOCUS_REF="$ref"
	top=$(tier_rank "$tier")
	cells=()
	for index in "${!TIERS[@]}"; do
		cells+=("—")
	done
	upstream="—"
	commit="unknown"

	echo "== layer $ref (tier $tier)"
	if bash scripts/vendor.sh &&
		corepack pnpm install --no-frozen-lockfile &&
		docker compose up -d --build --wait; then
		commit=$(git -C .cache/hocuspocus rev-parse --short HEAD 2>/dev/null || echo unknown)
		for index in "${!TIERS[@]}"; do
			if [ "$index" -gt "$top" ]; then
				break
			fi
			node scripts/policy.ts reset >/dev/null
			if mise run "tier:${TIERS[$index]}"; then
				cells[index]=pass
			else
				cells[index]=FAIL
				failed=1
			fi
		done
		if bash scripts/upstream-test.sh; then
			upstream=pass
		else
			upstream=FAIL
			failed=1
		fi
	else
		echo "layer $ref: setup failed (vendor, install or compose up)" >&2
		for index in "${!TIERS[@]}"; do
			if [ "$index" -le "$top" ]; then
				cells[index]=FAIL
			fi
		done
		upstream=FAIL
		failed=1
	fi
	docker compose down -v >/dev/null 2>&1 || true

	row="| ${ref##*/} | $commit"
	for cell in "${cells[@]}"; do
		row+=" | $cell"
	done
	ROWS+=("$row | $upstream |")
done 3< <(jq -r '.layers[] | [.ref, .tier] | @tsv' stack.json)

{
	echo "| layer | commit | baseline | wire | shutdown | transport | fallback | upstream ava |"
	echo "| --- | --- | --- | --- | --- | --- | --- | --- |"
	for row in "${ROWS[@]}"; do
		echo "$row"
	done
} > "$REPORT"

cat "$REPORT"
exit "$failed"
