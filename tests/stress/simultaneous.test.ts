// Replicates tests/server/onLoadDocument.ts:218 (simultaneous connections
// create one document) with 30 clients over the three transports at once.
import assert from "node:assert/strict";
import { test } from "node:test";
import { connect, HARNESS_URL } from "../lib/client.ts";
import { newRun, until } from "../lib/harness.ts";

const PREFIXES = { ws: "websocket", sse: "sse", poll: "polling" };
const PER_TRANSPORT = 10;
const ITEMS = 100;

test("30 clients connecting at once share one document", { timeout: 90_000 }, async (t) => {
	const run = newRun();
	const room = `simultaneous-${run}`;
	const clients = Object.keys(PREFIXES).flatMap((prefix) =>
		Array.from({ length: PER_TRANSPORT }, (_, index) => {
			const client = `${prefix}-${index}`;
			return { name: client, prefix, ...connect({ base: HARNESS_URL, client, room, run }) };
		}),
	);
	t.after(() => {
		for (const client of clients) {
			client.destroy();
		}
	});

	for (const { name, doc } of clients) {
		const items = doc.getArray<string>("items");
		for (let index = 0; index < ITEMS; index++) {
			items.push([`${name}:${index}`]);
		}
	}

	await until(() => clients.every((client) => client.provider.isSynced), 30_000);
	for (const { name, prefix, transport } of clients) {
		assert.equal(transport(), PREFIXES[prefix as keyof typeof PREFIXES], name);
	}

	await until(() => {
		const contents = clients.map(({ doc }) => JSON.stringify(doc.getArray("items").toArray()));
		assert.deepEqual(
			clients.map(({ doc }) => doc.getArray("items").length),
			clients.map(() => clients.length * ITEMS),
		);
		assert.equal(new Set(contents).size, 1, "the documents differ");
		return true;
	}, 60_000);

	const response = await fetch(new URL("/collab-stats", HARNESS_URL));
	const stats = await response.json();
	assert.equal(
		Object.keys(stats.documents).filter((name) => name === room).length,
		1,
		"one document for the room",
	);
	assert.equal(stats.documents[room], clients.length, "connections to the room");
});
