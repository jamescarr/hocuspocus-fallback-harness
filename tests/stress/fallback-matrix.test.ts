// Replicates tests/providerwebsocket/transports.ts:103-124 (blocked WebSockets
// with event streams that pass or are buffered) with nginx as the proxy.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connect, HARNESS_URL } from "../lib/client.ts";
import type { Client } from "../lib/client.ts";
import { newRun, until } from "../lib/harness.ts";

test("each client ends on the transport its proxy lets through", { timeout: 60_000 }, async (t) => {
	const run = newRun();
	const expected: Record<string, string> = {
		"ws-a": "websocket",
		"sse-a": "sse",
		"poll-a": "polling",
		"buf-a": "polling",
	};
	const clients: Record<string, Client> = {};
	for (const client of Object.keys(expected)) {
		clients[client] = connect({ base: HARNESS_URL, client, room: `matrix-${run}`, run });
	}
	t.after(() => {
		for (const client of Object.values(clients)) {
			client.destroy();
		}
	});

	await until(() => Object.values(clients).every((client) => client.provider.isSynced));
	const transports = Object.fromEntries(
		Object.entries(clients).map(([name, client]) => [name, client.transport()]),
	);
	assert.deepEqual(transports, expected);
});
