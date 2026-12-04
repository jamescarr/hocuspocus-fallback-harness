// nginx refuses frank's WebSocket and buffers his event stream although the
// server asks it not to: the stream never opens, and he ends up on polling.
import assert from "node:assert/strict";
import { test } from "@playwright/test";
import { resetPolicies, setPolicy } from "../../scripts/policy.ts";
import { call, drawStroke, openClient } from "../lib/canvas.ts";
import { accessLog, newRun, until } from "../lib/harness.ts";

test.afterAll(() => {
	resetPolicies();
});

test("a buffered event stream falls back to polling", async ({ browser }, testInfo) => {
	setPolicy("frank", "no-ws-buffered-sse");
	const run = newRun();
	const room = `buffered-${run}`;
	const clients = await Promise.all(
		["frank", "alice"].map((name) => openClient(browser, testInfo, name, room, run)),
	);
	const [frank, alice] = clients;

	await until(async () => {
		assert.equal(await call(frank.page, "transport"), "polling");
		assert.ok(await call(frank.page, "synced"), "frank synced");
		assert.ok(await call(alice.page, "synced"), "alice synced");
		return true;
	});

	await drawStroke(frank.page, 60, 150);
	await drawStroke(alice.page, 400, 150);
	await until(async () => {
		const counts = await Promise.all(clients.map(({ page }) => call(page, "strokeCount")));
		assert.deepEqual(counts, [2, 2]);
		const digests = await Promise.all(clients.map(({ page }) => call(page, "digest")));
		assert.equal(digests[0], digests[1], "the canvases differ");
		return true;
	});

	await Promise.all(clients.map(({ context }) => context.close()));

	await until(() => {
		const log = accessLog(run).filter((entry) => entry.client === "frank");
		// nginx held the whole stream, so not a byte reached frank before he
		// gave up on it (499: the client closed the request).
		assert.ok(
			log.some(
				(e) =>
					e.method === "GET" && e.transport === "sse" && e.status === 499 && e.bytes === 0,
			),
			"frank: an event stream nginx swallowed",
		);
		assert.ok(
			log.some((e) => e.transport === "polling" && e.status === 200),
			"frank: long-polling",
		);
		return true;
	});
});
