// The event stream of the HTTP fallback, through nginx: it opens, and it is
// only usable when nginx does not buffer it. Tier 2.
import assert from "node:assert/strict";
import { test } from "node:test";
import { HARNESS_URL } from "../lib/client.ts";
import { newRun } from "../lib/harness.ts";
import { openStream } from "../lib/wire.ts";

test("an event stream opens through nginx and delivers the probe", { timeout: 60_000 }, async () => {
	const run = newRun();
	const stream = openStream(HARNESS_URL, "sse-wire", run);
	await stream.readUntil((text) => text.includes("\n:probe\n"), 5000);

	const response = await stream.ready;
	assert.equal(response.status, 200);
	assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);

	const opened = /event: hp-open\ndata: (.*)\n/.exec(stream.text());
	assert.ok(opened, "an hp-open event");
	const { key, heartbeatInterval, maxPayload } = JSON.parse(opened[1]!) as {
		key: string;
		heartbeatInterval: number;
		maxPayload: number;
	};
	assert.ok(typeof key === "string" && key.length > 0);
	assert.ok(heartbeatInterval > 0);
	assert.ok(maxPayload > 0);
	stream.abort();
});

test("a proxy that buffers the event stream delivers no probe", { timeout: 60_000 }, async () => {
	const run = newRun();
	const stream = openStream(HARNESS_URL, "buf-wire", run);
	await assert.rejects(stream.readUntil((text) => text.includes(":probe"), 3000));
	stream.abort();
});
