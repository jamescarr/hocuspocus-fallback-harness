// A long-polling session through nginx: it authenticates, receives what a
// WebSocket client sends to the same room, and is acknowledged and closed.
// Tier 2.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connect, HARNESS_URL } from "../lib/client.ts";
import { newRun, until } from "../lib/harness.ts";
import { authFrame, openPolling } from "../lib/wire.ts";

test("a polling session authenticates, receives and acknowledges through nginx", { timeout: 60_000 }, async (t) => {
	const run = newRun();
	const room = `wire-${run}`;
	const session = await openPolling(HARNESS_URL, "poll-wire", run);
	assert.equal(await session.post(1, [authFrame(room)]), 204);

	const first = await session.poll(0, 10_000);
	assert.equal(first.status, 200);
	assert.ok(first.ids.length > 0);
	let cursor = Math.max(...first.ids);

	const ws = connect({ base: HARNESS_URL, client: "ws-wire", room, run, defaults: true });
	t.after(() => ws.destroy());
	await until(() => ws.provider.isSynced, 10_000);
	ws.provider.sendStateless(`echo:hello-${run}`);

	const needle = Buffer.from(`hello-${run}`);
	const deadline = Date.now() + 10_000;
	let received = false;
	while (!received) {
		const remaining = deadline - Date.now();
		assert.ok(remaining > 0, "the WebSocket client's message did not arrive within 10 s");
		const answer = await session.poll(cursor, remaining);
		if (answer.ids.length > 0) {
			cursor = Math.max(...answer.ids);
		}
		received = answer.data.some((data) => Buffer.from(data, "base64").includes(needle));
	}

	assert.equal(await session.ping(cursor), 204);
	assert.equal(await session.wrongKey(cursor), 404);
	assert.equal(await session.close(), 204);
	assert.equal((await session.poll(cursor, 5000)).status, 404);
});
