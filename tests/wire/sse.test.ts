// The event stream of the HTTP fallback, through nginx: it opens, and it is
// only usable when nginx does not buffer it. Tier 2.
import assert from "node:assert/strict";
import { test } from "node:test";
import { HARNESS_URL } from "../lib/client.ts";
import { newRun } from "../lib/harness.ts";
import { openEvent, openStream } from "../lib/wire.ts";

test("an event stream opens through nginx and delivers the probe", { timeout: 60_000 }, async (t) => {
	const run = newRun();
	const stream = openStream(HARNESS_URL, "sse-wire", run);
	t.after(() => stream.abort());
	await stream.readUntil((text) => text.includes("\n:probe\n"), 5000);

	const response = await stream.ready;
	assert.equal(response.status, 200);
	assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);

	const opened = openEvent(stream.text());
	assert.ok(opened, "an hp-open event");
	assert.ok(typeof opened.key === "string" && opened.key.length > 0);
	assert.ok(opened.heartbeatInterval > 0);
	assert.ok(opened.maxPayload > 0);
});

test("a proxy that buffers the event stream delivers no probe", { timeout: 60_000 }, async (t) => {
	const run = newRun();
	const stream = openStream(HARNESS_URL, "buf-wire", run);
	t.after(() => stream.abort());
	// The timeout, not a stream that failed or ended: those reject as well.
	await assert.rejects(
		stream.readUntil((text) => text.includes(":probe"), 3000),
		/not seen within 3000 ms/,
	);
});
