// nginx starts blocking transports of a client that is already connected: it
// moves to the next transport and keeps drawing with the others.
import assert from "node:assert/strict";
import { test } from "@playwright/test";
import { resetPolicies, setPolicy } from "../../scripts/policy.ts";
import { call, drawStroke, openClient } from "../lib/canvas.ts";
import type { CanvasClient } from "../lib/canvas.ts";
import { newRun, until } from "../lib/harness.ts";

test.afterAll(() => {
	resetPolicies();
});

async function connectedOver(client: CanvasClient, transport: string) {
	await until(async () => {
		assert.equal(await call(client.page, "transport"), transport, client.client);
		assert.equal(await call(client.page, "status"), "connected", client.client);
		assert.ok(await call(client.page, "synced"), client.client);
		return true;
	});
}

async function converged(clients: CanvasClient[], strokes: number) {
	await until(async () => {
		const counts = await Promise.all(clients.map(({ page }) => call(page, "strokeCount")));
		assert.deepEqual(counts, clients.map(() => strokes));
		const digests = await Promise.all(clients.map(({ page }) => call(page, "digest")));
		assert.equal(new Set(digests).size, 1, "the canvases differ");
		return true;
	});
}

test("a connected client falls back when nginx starts blocking its transports", async ({
	browser,
}, testInfo) => {
	setPolicy("dave", "open");
	setPolicy("erin", "open");
	const run = newRun();
	const room = `toggle-${run}`;
	const dave = await openClient(browser, testInfo, "dave", room, run);
	const erin = await openClient(browser, testInfo, "erin", room, run);
	await connectedOver(dave, "websocket");
	await connectedOver(erin, "websocket");

	await drawStroke(dave.page, 60, 150);
	await converged([dave, erin], 1);

	// The reload cuts every connection of the old worker: dave's WebSocket is
	// refused from now on, erin's comes back.
	setPolicy("dave", "no-ws");
	await drawStroke(dave.page, 300, 150);
	await connectedOver(dave, "sse");
	await connectedOver(erin, "websocket");
	await converged([dave, erin], 2);

	setPolicy("dave", "no-ws-no-sse");
	await drawStroke(dave.page, 540, 150);
	await connectedOver(dave, "polling");
	await converged([dave, erin], 3);

	// A new page forgets the transports that failed.
	setPolicy("dave", "open");
	await dave.page.reload();
	await connectedOver(dave, "websocket");
	await converged([dave, erin], 3);

	await Promise.all([dave.context.close(), erin.context.close()]);
});
