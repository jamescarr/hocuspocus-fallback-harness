// Replicates tests/provider/httpTransports.ts:230 (messages arrive in order
// while a POST is in flight) with 500 messages per client over each transport.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connect, HARNESS_URL } from "../lib/client.ts";
import { newRun, until } from "../lib/harness.ts";

const SENDERS = ["ws-0", "sse-0", "poll-0"];
const MESSAGES = 500;

test("stateless messages arrive complete and in order on every transport", { timeout: 120_000 }, async (t) => {
	const run = newRun();
	const clients = SENDERS.map((client) =>
		connect({ base: HARNESS_URL, client, room: `ordering-${run}`, run }),
	);
	t.after(() => {
		for (const client of clients) {
			client.destroy();
		}
	});
	await until(() => clients.every((client) => client.provider.isSynced));

	// Back to back: the HTTP transports batch them into POSTs while earlier
	// ones are still in flight.
	for (let index = 0; index < MESSAGES; index++) {
		for (const [position, client] of clients.entries()) {
			client.provider.sendStateless(`echo:${SENDERS[position]}:${index}`);
		}
	}

	await until(
		() => clients.every((client) => client.stateless.length >= SENDERS.length * MESSAGES),
		90_000,
	);
	const expected = Array.from({ length: MESSAGES }, (_, index) => index);
	for (const [position, client] of clients.entries()) {
		assert.equal(client.stateless.length, SENDERS.length * MESSAGES, SENDERS[position]);
		for (const sender of SENDERS) {
			const received = client.stateless
				.filter((payload) => payload.startsWith(`${sender}:`))
				.map((payload) => Number(payload.slice(sender.length + 1)));
			assert.deepEqual(received, expected, `${SENDERS[position]} from ${sender}`);
		}
		assert.deepEqual(client.closeCodes, [], SENDERS[position]);
	}
});
