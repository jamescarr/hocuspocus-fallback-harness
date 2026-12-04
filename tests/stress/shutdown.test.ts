// Replicates tests/server/httpFallback.ts:884 and :987 (`destroy()` closes the
// HTTP sessions with 1001 and waits for the close to reach the client) by
// stopping the collab-strict container, then starting it again.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { reloadNginx } from "../../scripts/policy.ts";
import { connect, HARNESS_STRICT_URL } from "../lib/client.ts";
import { newRun, until } from "../lib/harness.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const ITEMS = 50;

// Asynchronous: the clients have to keep receiving while docker waits.
async function compose(...args: string[]): Promise<string> {
	const { stdout } = await promisify(execFile)("docker", ["compose", ...args], { cwd: ROOT });
	return stdout;
}

test("a server shutting down closes HTTP sessions with 1001, and clients come back", { timeout: 120_000 }, async (t) => {
	const run = newRun();
	const room = `shutdown-${run}`;
	const names = ["ws-0", "sse-0", "poll-0"];
	const clients = names.map((client) =>
		connect({ base: HARNESS_STRICT_URL, client, room, run, keepaliveMs: 500 }),
	);
	t.after(() => {
		for (const client of clients) {
			client.destroy();
		}
	});
	const [, sse, poll] = clients;

	await until(() => clients.every((client) => client.provider.isSynced));
	assert.deepEqual(
		clients.map((client) => client.transport()),
		["websocket", "sse", "polling"],
	);
	const items = clients[0].doc.getArray<number>("items");
	for (let index = 0; index < ITEMS; index++) {
		items.push([index]);
	}
	await until(() => clients.every((client) => client.doc.getArray("items").length === ITEMS));

	// SIGTERM: the server runs destroy(), which waits for the close events to
	// go out before the process exits.
	await compose("stop", "-t", "20", "collab-strict");
	assert.ok(sse.closeCodes.includes(1001), `sse-0 close codes: ${sse.closeCodes}`);
	assert.ok(poll.closeCodes.includes(1001), `poll-0 close codes: ${poll.closeCodes}`);

	await compose("start", "collab-strict");
	await until(async () => {
		const health = await compose("ps", "--format", "{{.Health}}", "collab-strict");
		return health.trim() === "healthy";
	}, 60_000, 500);
	// The container may come back with another address.
	reloadNginx();

	await until(() => clients.every((client) => client.provider.isSynced), 60_000);
	await until(() => {
		const contents = clients.map(({ doc }) => doc.getArray<number>("items").toArray());
		for (const [index, content] of contents.entries()) {
			assert.deepEqual(
				content,
				Array.from({ length: ITEMS }, (_, item) => item),
				names[index],
			);
		}
		return true;
	});
});
