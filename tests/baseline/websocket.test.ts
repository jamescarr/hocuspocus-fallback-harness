// The default provider, as the canvas page of a browser builds it, syncs over
// WebSocket through nginx. Tier 1: a stack layer that breaks this breaks
// everything above it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connect, HARNESS_URL } from "../lib/client.ts";
import { accessLog, newRun, until } from "../lib/harness.ts";

const ITEMS = 100;

test("two default providers sync over WebSocket through nginx", { timeout: 60_000 }, async (t) => {
	const run = newRun();
	const room = `baseline-${run}`;
	const a = connect({ base: HARNESS_URL, client: "ws-a", room, run, defaults: true });
	const b = connect({ base: HARNESS_URL, client: "ws-b", room, run, defaults: true });
	t.after(() => {
		a.destroy();
		b.destroy();
	});
	await until(() => a.provider.isSynced && b.provider.isSynced, 30_000);

	a.doc.getArray<number>("items").push(Array.from({ length: ITEMS }, (_, index) => index));
	await until(() => b.doc.getArray<number>("items").length === ITEMS);
	assert.equal(a.doc.getArray<number>("items").length, ITEMS);

	a.provider.sendStateless(`echo:ping-${run}`);
	await until(() => [a, b].every((client) => client.stateless.some((text) => text.includes(`ping-${run}`))));

	assert.deepEqual(a.closeCodes, []);
	assert.deepEqual(b.closeCodes, []);

	// nginx logs a WebSocket when it closes: close both before reading the log.
	a.destroy();
	b.destroy();
	const log = await until(() => {
		const entries = accessLog(run);
		const upgraded = ["ws-a", "ws-b"].every((client) =>
			entries.some((entry) => entry.client === client && entry.status === 101),
		);
		return upgraded ? entries : undefined;
	}, 15_000);
	assert.ok(log, "both clients upgraded");
	assert.deepEqual(log.filter((entry) => entry.transport !== ""), []);
});
