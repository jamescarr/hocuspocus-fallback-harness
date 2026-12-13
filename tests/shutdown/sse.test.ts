// A server that shuts down ends an open event stream with the 1001 close
// event. Tier 3: stops the strict collab container, so it runs alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { reloadNginx } from "../../scripts/policy.ts";
import { HARNESS_STRICT_URL } from "../lib/client.ts";
import { compose, newRun, until } from "../lib/harness.ts";
import { authFrame, collabUrl, openEvent, openStream } from "../lib/wire.ts";

test("a server shutting down ends an event stream with 1001", { timeout: 120_000 }, async (t) => {
	const run = newRun();
	const room = `shutdown-sse-${run}`;
	const stream = openStream(HARNESS_STRICT_URL, "sse-wire", run);
	let pings: ReturnType<typeof setInterval> | undefined;
	// Nothing of this test may keep the process alive when an assertion fails.
	t.after(() => {
		clearInterval(pings);
		stream.abort();
	});
	t.after(async () => {
		await compose("start", "collab-strict");
		await until(async () => (await compose("ps", "--format", "{{.Health}}", "collab-strict")).trim() === "healthy", 60_000);
		reloadNginx();
	});

	await stream.readUntil((text) => text.includes(":probe"), 5000);
	const opened = openEvent(stream.text());
	assert.ok(opened, "an hp-open event");
	const { key } = opened;

	const authenticate = await fetch(
		collabUrl(HARNESS_STRICT_URL, "sse-wire", run, {
			hp_sid: stream.sessionId,
			hp_seq: "1",
			hp_cursor: "0",
		}),
		{
			method: "POST",
			body: `${key}\n${Buffer.from(authFrame(room)).toString("base64")}`,
		},
	);
	assert.equal(authenticate.status, 204);
	await stream.readUntil((text) => /^id: \d+$/m.test(text), 5000);

	// Keep the session alive: the strict server times out after 2 s of silence.
	const acknowledge = () => {
		const highest = Math.max(...[...stream.text().matchAll(/^id: (\d+)$/gm)].map((match) => Number(match[1])));
		return fetch(
			collabUrl(HARNESS_STRICT_URL, "sse-wire", run, {
				hp_sid: stream.sessionId,
				hp_cursor: String(highest),
			}),
			{ method: "POST", body: key },
		).then((response) => response.arrayBuffer());
	};
	pings = setInterval(() => void acknowledge().catch(() => undefined), 500);

	await compose("stop", "-t", "20", "collab-strict");
	clearInterval(pings);
	await stream.readToEnd(10_000);
	assert.ok(
		stream.text().endsWith('event: hp-close\ndata: {"code":1001,"reason":"Going Away"}\n\n'),
		`the stream ends with the 1001 close event, got ${JSON.stringify(stream.text().slice(-120))}`,
	);
});
