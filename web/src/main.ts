// One client of the shared canvas. Its name (`?client=`) is what nginx's
// per-client switches key on, so it travels in the collab URL.
import { HocuspocusProvider, WebSocketStatus } from "@hocuspocus/provider";
import * as Y from "yjs";

type Transport = "websocket" | "sse" | "polling";

interface Harness {
	client: string;
	transport(): Transport | null;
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

const WIDTH = 800;
const HEIGHT = 500;
const CLIENT = /^[a-z0-9-]{1,32}$/;
const COLORS: Record<string, string> = {
	alice: "#2563eb",
	bob: "#16a34a",
	carol: "#dc2626",
};
// The provider tries the transports in this order; anything past the first
// is a fallback.
const BANNERS: Record<Transport, { title: string; detail: string }> = {
	websocket: { title: "WebSocket", detail: "primary transport" },
	sse: {
		title: "Fallback 1: server-sent events",
		detail: "WebSocket unavailable",
	},
	polling: {
		title: "Fallback 2: long-polling",
		detail: "WebSocket and server-sent events unavailable",
	},
};

const params = new URLSearchParams(location.search);
const client = params.get("client") ?? "";
const room = params.get("room") || "demo";
const run = params.get("run") ?? "";

function element<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	properties: Partial<HTMLElementTagNameMap[K]> = {},
	...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
	const node = Object.assign(document.createElement(tag), properties);
	node.append(...children);
	return node;
}

function colorOf(name: string): string {
	if (COLORS[name]) {
		return COLORS[name];
	}
	let hash = 0;
	for (const character of name) {
		hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
	}
	return `hsl(${hash % 360} 70% 45%)`;
}

function scaled(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
	const ratio = window.devicePixelRatio || 1;
	canvas.width = WIDTH * ratio;
	canvas.height = HEIGHT * ratio;
	const context = canvas.getContext("2d");
	if (!context) {
		throw new Error("2d canvas context unavailable");
	}
	context.scale(ratio, ratio);
	return context;
}

function showChooser(app: HTMLElement) {
	const links = ["alice", "bob", "carol"].map((name) => {
		const query = new URLSearchParams(params);
		query.set("client", name);
		return element("a", { href: `/?${query}` }, `Join as ${name}`);
	});
	app.append(
		element(
			"section",
			{ className: "chooser" },
			element("h1", {}, "Hocuspocus fallback canvas"),
			element(
				"p",
				{},
				"Pick a client. nginx decides by name which transports it may use.",
			),
			...links,
		),
	);
}

function start(app: HTMLElement) {
	const color = colorOf(client);
	const doc = new Y.Doc();
	const strokes = doc.getArray<Y.Map<unknown>>("strokes");
	const closeCodes: number[] = [];
	let status: string = WebSocketStatus.Connecting;

	const query = new URLSearchParams({ client, run });
	const provider = new HocuspocusProvider({
		url: `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab?${query}`,
		name: room,
		document: doc,
		transports: ["websocket", "sse", "polling"],
		connectTimeout: 3000,
	});
	const awareness = provider.awareness;
	if (!awareness) {
		throw new Error("the provider has no awareness");
	}
	const transport = (): Transport | null =>
		provider.configuration.websocketProvider.transport;

	// Page
	const bannerTitle = element("strong", {}, "Connecting…");
	const bannerDetail = element("span", {});
	const banner = element("div", { id: "transport", role: "status" }, bannerTitle, bannerDetail);
	const clear = element("button", { type: "button" }, "Clear");
	const swatch = element("span", { className: "swatch" });
	swatch.style.background = color;
	const inkCanvas = element("canvas", { id: "ink" });
	const cursorCanvas = element("canvas", { id: "cursors" });
	const board = element("div", { className: "board" }, inkCanvas, cursorCanvas);
	app.append(
		banner,
		element("header", {}, swatch, element("h1", {}, client), clear),
		board,
	);
	const ink = scaled(inkCanvas);
	const cursors = scaled(cursorCanvas);

	const refreshBanner = () => {
		const current =
			status === WebSocketStatus.Connected ? transport() : null;
		const text = current ? BANNERS[current] : { title: "Connecting…", detail: "" };
		bannerTitle.textContent = text.title;
		bannerDetail.textContent = text.detail;
		banner.dataset.transport = current ?? "";
	};
	provider.on("status", ({ status: next }: { status: WebSocketStatus }) => {
		status = next;
		refreshBanner();
	});
	provider.on("synced", refreshBanner);
	provider.on("close", ({ event }: { event: CloseEvent }) => {
		closeCodes.push(event.code);
		refreshBanner();
	});

	// Strokes
	let drawScheduled = false;
	const drawStrokes = () => {
		drawScheduled = false;
		ink.clearRect(0, 0, WIDTH, HEIGHT);
		ink.lineWidth = 4;
		ink.lineCap = "round";
		ink.lineJoin = "round";
		for (const stroke of strokes) {
			const points = (stroke.get("points") as Y.Array<number>).toArray();
			if (points.length < 2) {
				continue;
			}
			ink.strokeStyle = String(stroke.get("color"));
			ink.beginPath();
			ink.moveTo(points[0], points[1]);
			for (let index = 2; index < points.length; index += 2) {
				ink.lineTo(points[index], points[index + 1]);
			}
			if (points.length === 2) {
				ink.lineTo(points[0] + 0.1, points[1]);
			}
			ink.stroke();
		}
	};
	strokes.observeDeep(() => {
		if (!drawScheduled) {
			drawScheduled = true;
			requestAnimationFrame(drawStrokes);
		}
	});

	const position = (event: PointerEvent): [number, number] => {
		const box = board.getBoundingClientRect();
		return [
			Math.round(event.clientX - box.left),
			Math.round(event.clientY - box.top),
		];
	};

	let current: Y.Array<number> | null = null;
	board.addEventListener("pointerdown", (event) => {
		board.setPointerCapture(event.pointerId);
		const [x, y] = position(event);
		const stroke = new Y.Map<unknown>();
		const points = new Y.Array<number>();
		points.push([x, y]);
		doc.transact(() => {
			stroke.set("id", `${client}-${crypto.randomUUID()}`);
			stroke.set("client", client);
			stroke.set("color", color);
			stroke.set("points", points);
			strokes.push([stroke]);
		});
		current = points;
	});
	board.addEventListener("pointermove", (event) => {
		const [x, y] = position(event);
		awareness.setLocalStateField("cursor", { x, y });
		current?.push([x, y]);
	});
	const end = () => {
		current = null;
	};
	board.addEventListener("pointerup", end);
	board.addEventListener("pointercancel", end);
	board.addEventListener("pointerleave", () => {
		awareness.setLocalStateField("cursor", null);
	});
	clear.addEventListener("click", () => {
		strokes.delete(0, strokes.length);
	});

	// Cursors of the other clients
	awareness.setLocalStateField("user", { name: client, color });
	const others = () =>
		[...awareness.getStates()]
			.filter(([id, state]) => id !== doc.clientID && state.user)
			.map(([, state]) => state);
	awareness.on("change", () => {
		cursors.clearRect(0, 0, WIDTH, HEIGHT);
		cursors.font = "600 12px system-ui, sans-serif";
		for (const { user, cursor } of others()) {
			if (!cursor) {
				continue;
			}
			cursors.fillStyle = user.color;
			cursors.beginPath();
			cursors.arc(cursor.x, cursor.y, 5, 0, Math.PI * 2);
			cursors.fill();
			cursors.fillText(user.name, cursor.x + 8, cursor.y - 8);
		}
	});

	window.__harness = {
		client,
		transport,
		status: () => status,
		synced: () => provider.isSynced,
		strokeCount: () => strokes.length,
		digest: () =>
			JSON.stringify(
				strokes
					.map((stroke) => ({
						id: String(stroke.get("id")),
						client: String(stroke.get("client")),
						points: (stroke.get("points") as Y.Array<number>).toArray(),
					}))
					.sort((a, b) => a.id.localeCompare(b.id)),
			),
		peers: () => others().map(({ user }) => String(user.name)).sort(),
		closeCodes: () => [...closeCodes],
	};
}

const app = document.getElementById("app");
if (!app) {
	throw new Error("#app is missing");
}
if (CLIENT.test(client)) {
	document.title = `${client}: Hocuspocus fallback canvas`;
	start(app);
} else {
	showChooser(app);
}
