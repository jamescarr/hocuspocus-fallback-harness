// Records the three-client demo on /wall.html: alice (WebSocket), bob (SSE)
// and carol (long-polling) each draw with real mouse input, then nginx starts
// refusing alice's WebSocket and she keeps drawing over SSE. Writes
// artifacts/demo.webm; scripts/encode-demo.sh turns it into docs/demo.mp4
// and docs/demo.gif.
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "@playwright/test";
import type { Frame, Page } from "@playwright/test";
import { call } from "../tests/lib/canvas.ts";
import { newRun, until } from "../tests/lib/harness.ts";
import { resetPolicies, setPolicy } from "./policy.ts";

type Point = [number, number];

const BASE = process.env.HARNESS_URL ?? "http://localhost:8080";
const VIEWPORT = { width: 2560, height: 720 };
const OUTPUT = "artifacts/demo.webm";
const NAMES = ["alice", "bob", "carol"];
// Pause after each mouse move while drawing: slow enough to watch a stroke
// grow on the other two canvases.
const MOVE_MS = 20;

function circle(cx: number, cy: number, radius: number): Point[] {
	return Array.from({ length: 91 }, (_, step) => {
		const angle = (step / 90) * Math.PI * 2 - Math.PI / 2;
		return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
	});
}

function wave(x0: number, x1: number, y: number, amplitude: number, periods: number): Point[] {
	return Array.from({ length: 101 }, (_, step) => {
		const t = step / 100;
		return [x0 + (x1 - x0) * t, y + amplitude * Math.sin(t * periods * Math.PI * 2)];
	});
}

function star(cx: number, cy: number, outer: number, inner: number): Point[] {
	const corners: Point[] = Array.from({ length: 11 }, (_, index) => {
		const angle = (index / 10) * Math.PI * 2 - Math.PI / 2;
		const radius = index % 2 === 0 ? outer : inner;
		return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
	});
	// Eight points per edge, so the star grows as smoothly as the other shapes.
	const edges = corners.slice(1).flatMap(([x, y], index) => {
		const [px, py] = corners[index];
		return Array.from({ length: 8 }, (_, step): Point => {
			const t = (step + 1) / 8;
			return [px + (x - px) * t, py + (y - py) * t];
		});
	});
	return [corners[0], ...edges];
}

function frameOf(page: Page, name: string): Frame {
	const frame = page.frame({ name });
	if (!frame) {
		throw new Error(`no frame for ${name}`);
	}
	return frame;
}

async function caption(page: Page, text: string) {
	await page.locator("#caption").evaluate((node, value) => {
		node.textContent = value;
	}, text);
}

/** Draws `points` (canvas coordinates) in the frame of `name` with the mouse. */
async function draw(page: Page, name: string, points: Point[]) {
	const box = await frameOf(page, name).locator(".board").boundingBox();
	if (!box) {
		throw new Error(`the canvas of ${name} is not visible`);
	}
	const [[x0, y0], ...rest] = points;
	await page.mouse.move(box.x + x0, box.y + y0, { steps: 10 });
	await page.mouse.down();
	for (const [x, y] of rest) {
		await page.mouse.move(box.x + x, box.y + y);
		await sleep(MOVE_MS);
	}
	await page.mouse.up();
}

async function connected(page: Page, expected: Record<string, string>) {
	await until(async () => {
		for (const [name, transport] of Object.entries(expected)) {
			const frame = frameOf(page, name);
			if (
				(await call(frame, "status")) !== "connected" ||
				(await call(frame, "transport")) !== transport ||
				!(await call(frame, "synced"))
			) {
				return false;
			}
		}
		return true;
	});
}

async function converged(page: Page, strokes: number) {
	await until(async () => {
		const counts = await Promise.all(NAMES.map((name) => call(frameOf(page, name), "strokeCount")));
		const digests = await Promise.all(NAMES.map((name) => call(frameOf(page, name), "digest")));
		return counts.every((count) => count === strokes) && new Set(digests).size === 1;
	});
}

resetPolicies();
const browser = await chromium.launch();
try {
	const context = await browser.newContext({
		viewport: VIEWPORT,
		recordVideo: { dir: "artifacts/demo-raw", size: VIEWPORT },
	});
	const page = await context.newPage();
	const video = page.video();
	if (!video) {
		throw new Error("the page is not being recorded");
	}

	await page.goto(`${BASE}/wall.html?room=demo-${newRun()}`);
	await connected(page, { alice: "websocket", bob: "sse", carol: "polling" });
	await sleep(2500);

	await caption(page, "alice draws over WebSocket. bob and carol see the stroke as it grows.");
	await draw(page, "alice", circle(170, 230, 95));
	await caption(page, "bob draws over server-sent events.");
	await draw(page, "bob", wave(300, 500, 230, 60, 2));
	await caption(page, "carol draws over long-polling.");
	await draw(page, "carol", star(640, 230, 100, 42));
	await converged(page, 3);
	await page.mouse.move(VIEWPORT.width / 2, 10, { steps: 10 });
	await sleep(2000);

	await caption(page, "Now nginx refuses alice's WebSocket too: mise run policy set alice no-ws");
	await sleep(1500);
	setPolicy("alice", "no-ws");
	await connected(page, { alice: "sse", bob: "sse", carol: "polling" });
	await caption(page, "alice falls back to server-sent events and keeps drawing with the others.");
	await sleep(1500);
	await draw(page, "alice", wave(80, 720, 410, 18, 5));
	await converged(page, 4);
	await page.mouse.move(VIEWPORT.width / 2, 10, { steps: 10 });
	await sleep(3000);

	await context.close();
	await video.saveAs(OUTPUT);
	console.log(`recorded ${OUTPUT}`);
} finally {
	await browser.close();
	resetPolicies();
}
