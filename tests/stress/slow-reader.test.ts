// Replicates tests/server/httpFallback.ts:392 and :423 (a client that reads
// slower than its document changes is closed with 4408), on the server with
// a 2 s `timeout` and nginx limiting the crawling client to 20 kB/s.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resetPolicies, setPolicy } from "../../scripts/policy.ts";
import { connect, HARNESS_STRICT_URL } from "../lib/client.ts";
import { newRun, until } from "../lib/harness.ts";

const CRAWL_RATE = 20_000;
const PAYLOADS = 60;

before(() => {
	setPolicy("sse-crawl", "no-ws", CRAWL_RATE);
	setPolicy("poll-crawl", "no-ws-no-sse", CRAWL_RATE);
});
after(() => {
	resetPolicies();
});

for (const [crawler, healthy, transport] of [
	["sse-crawl", "sse-0", "sse"],
	["poll-crawl", "poll-0", "polling"],
]) {
	test(`${transport}: a client slower than its document is closed with 4408`, { timeout: 120_000 }, async (t) => {
		const run = newRun();
		const room = `slow-reader-${transport}-${run}`;
		const slow = connect({ base: HARNESS_STRICT_URL, client: crawler, room, run, keepaliveMs: 500 });
		const fine = connect({ base: HARNESS_STRICT_URL, client: healthy, room, run, keepaliveMs: 500 });
		const sender = connect({ base: HARNESS_STRICT_URL, client: "ws-0", room, run, keepaliveMs: 500 });
		const clients = [slow, fine, sender];
		t.after(() => {
			for (const client of clients) {
				client.destroy();
			}
		});

		await until(() => clients.every((client) => client.provider.isSynced));
		assert.deepEqual(
			clients.map((client) => client.transport()),
			[transport, transport, "websocket"],
		);

		// 60 payloads of 300 000 characters, 100 ms apart: 18 MB in 6 s.
		sender.provider.sendStateless(`burst:${PAYLOADS}:300000:100`);

		await until(() => slow.closeCodes.includes(4408), 30_000);
		await until(
			() => [fine, sender].every((client) => client.stateless.length >= PAYLOADS),
			30_000,
		);
		for (const [name, client] of [
			[healthy, fine],
			["ws-0", sender],
		] as const) {
			assert.equal(client.stateless.length, PAYLOADS, name);
			assert.deepEqual(client.closeCodes, [], name);
		}
	});
}
