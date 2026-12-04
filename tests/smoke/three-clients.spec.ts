// Three browsers draw on one canvas: alice over WebSocket, bob over SSE (nginx
// refuses his WebSocket), carol over long-polling (nginx refuses her
// WebSocket and SSE).
import assert from "node:assert/strict";
import { test } from "@playwright/test";
import { resetPolicies } from "../../scripts/policy.ts";
import { BASE, call, drawStroke, openClient } from "../lib/canvas.ts";
import { accessLog, newRun, until } from "../lib/harness.ts";

const NAMES = ["alice", "bob", "carol"];

test("three clients share one canvas over websocket, sse and polling", async ({
	browser,
}, testInfo) => {
	resetPolicies();
	const run = newRun();
	const room = `smoke-${run}`;
	const clients = await Promise.all(
		NAMES.map((name) => openClient(browser, testInfo, name, room, run)),
	);
	const each = <T>(read: (page: (typeof clients)[number]["page"]) => Promise<T>) =>
		Promise.all(clients.map(({ page }) => read(page)));

	await until(async () =>
		(await each((page) => call(page, "synced"))).every(Boolean),
	);
	assert.deepEqual(await each((page) => call(page, "transport")), [
		"websocket",
		"sse",
		"polling",
	]);

	// Each draws one stroke in its own third of the canvas.
	await Promise.all(
		clients.map(({ page }, index) => drawStroke(page, 60 + index * 250, 200)),
	);
	await until(async () => {
		assert.deepEqual(await each((page) => call(page, "strokeCount")), [3, 3, 3]);
		const digests = await each((page) => call(page, "digest"));
		assert.equal(new Set(digests).size, 1, "the three canvases differ");
		return true;
	});

	// Awareness: everybody sees the other two.
	const box = await clients[0].page.locator(".board").boundingBox();
	assert.ok(box);
	await clients[0].page.mouse.move(box.x + 400, box.y + 400);
	await until(async () => {
		const peers = await each((page) => call(page, "peers"));
		assert.deepEqual(
			peers,
			NAMES.map((name) => NAMES.filter((other) => other !== name)),
		);
		return true;
	});

	assert.deepEqual(await each((page) => call(page, "closeCodes")), [[], [], []]);

	// The wall: the same three clients side by side, for the screenshot.
	const wall = await browser.newContext({
		viewport: { width: 2580, height: 720 },
		recordVideo: {
			dir: testInfo.outputPath("videos", "wall"),
			size: { width: 2580, height: 720 },
		},
	});
	const wallPage = await wall.newPage();
	await wallPage.goto(`${BASE}/wall.html?${new URLSearchParams({ room, run })}`);
	await until(async () => {
		for (const name of NAMES) {
			const frame = wallPage.frame({ name });
			assert.ok(frame, `frame ${name}`);
			assert.equal(await call(frame, "strokeCount"), 3, name);
			assert.ok(await call(frame, "transport"), name);
			assert.equal(await call(frame, "status"), "connected", name);
		}
		return true;
	});
	// Let every frame paint its strokes and badge.
	await wallPage.waitForTimeout(500);
	await wallPage.screenshot({ path: "artifacts/three-clients.png" });

	await Promise.all([...clients.map(({ context }) => context.close()), wall.close()]);

	// nginx logs a WebSocket or an event stream when it ends, i.e. now.
	await until(() => {
		const log = accessLog(run);
		const of = (client: string) => log.filter((entry) => entry.client === client);
		const alice = of("alice");
		const bob = of("bob");
		const carol = of("carol");

		assert.ok(alice.some((e) => e.status === 101), "alice: a WebSocket");
		assert.ok(alice.every((e) => e.transport === ""), "alice: no HTTP transport");

		assert.ok(
			bob.some((e) => e.status === 403 && e.upgrade === "websocket"),
			"bob: WebSocket refused",
		);
		assert.ok(bob.every((e) => e.status !== 101), "bob: no WebSocket");
		assert.ok(
			bob.some((e) => e.method === "GET" && e.transport === "sse" && e.status === 200),
			"bob: an event stream",
		);

		assert.ok(
			carol.some((e) => e.status === 403 && e.upgrade === "websocket"),
			"carol: WebSocket refused",
		);
		assert.ok(
			carol.some((e) => e.status === 403 && e.transport === "sse"),
			"carol: event stream refused",
		);
		assert.ok(carol.every((e) => e.status !== 101), "carol: no WebSocket");
		assert.ok(
			carol.every((e) => !(e.status === 200 && e.transport === "sse")),
			"carol: no event stream",
		);
		assert.ok(
			carol.some((e) => e.status === 200 && e.transport === "polling"),
			"carol: long-polling",
		);
		return true;
	});
});
