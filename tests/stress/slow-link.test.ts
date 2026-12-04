// Replicates tests/provider/httpSlowLink.ts:63 (a 1 MB message on a slow link,
// then ticks) with nginx limiting the receivers to 250 kB/s.
//
// Behind nginx the server counts a message as delivered once nginx and the
// kernel buffers in between took it, so "the download takes longer than
// `timeout`" cannot be arranged from outside (HttpFallback.ts:313-319). This
// test runs against the 60 s `timeout` and checks order and completeness on
// the slow link; the timeout property stays with upstream's in-process test,
// which `mise run upstream:test` runs.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, test } from "node:test";
import { resetPolicies, setPolicy } from "../../scripts/policy.ts";
import { connect, HARNESS_URL } from "../lib/client.ts";
import { newRun, until } from "../lib/harness.ts";

const RATE = 250_000;
// Far below the 5.3 s the rate allows, far above an unthrottled link.
const MIN_SLOW_LINK_MS = 2000;
const TICKS = 14;

before(() => {
	setPolicy("sse-slow", "no-ws", RATE);
	setPolicy("poll-slow", "no-ws-no-sse", RATE);
});
after(() => {
	resetPolicies();
});

test("a 1 MB message and the ticks after it arrive in order on a slow link", { timeout: 120_000 }, async (t) => {
	const run = newRun();
	const room = `slow-link-${run}`;
	const receivers = ["sse-slow", "poll-slow"].map((client) =>
		connect({ base: HARNESS_URL, client, room, run }),
	);
	const sender = connect({ base: HARNESS_URL, client: "ws-0", room, run });
	const clients = [...receivers, sender];
	t.after(() => {
		for (const client of clients) {
			client.destroy();
		}
	});

	await until(() => clients.every((client) => client.provider.isSynced));
	assert.deepEqual(
		receivers.map((client) => client.transport()),
		["sse", "polling"],
	);

	const sentAt = Date.now();
	sender.provider.sendStateless("echo:before");
	sender.provider.sendStateless(`echo:${"x".repeat(1_000_000)}`);
	// Milliseconds until each receiver has the 1 MB message.
	const arrivals = receivers.map((client) =>
		until(() => (client.stateless.length >= 2 ? Date.now() - sentAt : 0), 60_000, 50),
	);
	for (let tick = 0; tick < TICKS; tick++) {
		sender.provider.sendStateless(`echo:tick ${tick}`);
		await sleep(150);
	}

	const expected = [
		"before",
		"1000000 characters",
		...Array.from({ length: TICKS }, (_, tick) => `tick ${tick}`),
	];
	await until(
		() => receivers.every((client) => client.stateless.length >= expected.length),
		60_000,
	);
	const durations = await Promise.all(arrivals);
	for (const [index, client] of receivers.entries()) {
		const name = ["sse-slow", "poll-slow"][index];
		assert.deepEqual(client.stateless, expected, name);
		assert.deepEqual(client.closeCodes, [], name);
		t.diagnostic(`${name}: the 1 MB message took ${durations[index]} ms`);
		// The message is 1.33 MB as base64: 5.3 s at the rate. nginx credits the
		// time a response has been open, so an event stream gets it sooner,
		// but an unthrottled link takes a fraction of a second.
		assert.ok(
			durations[index] >= MIN_SLOW_LINK_MS,
			`${name}: the 1 MB message arrived after ${durations[index]} ms, too fast for ${RATE} B/s`,
		);
	}
});
