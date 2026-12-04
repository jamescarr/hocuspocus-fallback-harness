// Playwright helpers for the canvas page (web/src/main.ts).
import type { Browser, BrowserContext, Frame, Page, TestInfo } from "@playwright/test";

/** `window.__harness` of web/src/main.ts. */
interface Harness {
	client: string;
	transport(): "websocket" | "sse" | "polling" | null;
	status(): string;
	synced(): boolean;
	strokeCount(): number;
	digest(): string;
	peers(): string[];
	closeCodes(): number[];
}

declare global {
	interface Window {
		__harness: Harness;
	}
}

type Method = Exclude<keyof Harness, "client">;

export const BASE = process.env.HARNESS_URL ?? "http://localhost:8080";

export interface CanvasClient {
	client: string;
	context: BrowserContext;
	page: Page;
}

/** A browser of its own for `client`, on the canvas of `room`. */
export async function openClient(
	browser: Browser,
	testInfo: TestInfo,
	client: string,
	room: string,
	run: string,
): Promise<CanvasClient> {
	const context = await browser.newContext({
		viewport: { width: 860, height: 680 },
		recordVideo: {
			dir: testInfo.outputPath("videos", client),
			size: { width: 860, height: 680 },
		},
	});
	const page = await context.newPage();
	await page.goto(`${BASE}/?${new URLSearchParams({ client, room, run })}`);
	return { client, context, page };
}

/** Calls `window.__harness[method]()`; throws until the page has set it up. */
export function call<M extends Method>(
	target: Page | Frame,
	method: M,
): Promise<ReturnType<Harness[M]>> {
	return target.evaluate(
		(name) => window.__harness[name]() as ReturnType<Harness[M]>,
		method,
	);
}

/** Draws one stroke with real mouse input, starting at (x, y) of the canvas. */
export async function drawStroke(page: Page, x: number, y: number) {
	const box = await page.locator(".board").boundingBox();
	if (!box) {
		throw new Error("the canvas is not visible");
	}
	await page.mouse.move(box.x + x, box.y + y);
	await page.mouse.down();
	for (let step = 1; step <= 10; step++) {
		await page.mouse.move(
			box.x + x + step * 15,
			box.y + y + (step % 2 === 0 ? -25 : 25),
			{ steps: 2 },
		);
	}
	await page.mouse.up();
}
