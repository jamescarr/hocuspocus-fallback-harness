// A Node client built like the canvas page builds its provider: the same
// transports, the same connect timeout, the name in the collab URL.
import { HocuspocusProvider } from "@hocuspocus/provider";
import type { HocuspocusTransport } from "@hocuspocus/provider";
import * as Y from "yjs";

export interface Client {
	provider: HocuspocusProvider;
	doc: Y.Doc;
	/** Stateless payloads received; one longer than 100 characters as "<length> characters". */
	stateless: string[];
	/** Code of every close event. */
	closeCodes: number[];
	/** The transport in use, or being tried. */
	transport(): HocuspocusTransport | null;
	destroy(): void;
}

export function connect(options: {
	/** HARNESS_URL or HARNESS_STRICT_URL */
	base: string;
	/** Policy comes from the name: ws-*, sse-*, poll-*, buf-*, or a name set with setPolicy. */
	client: string;
	room: string;
	run: string;
	/**
	 * Send a stateless "keepalive" (ignored by server/collab.ts) this often, in
	 * ms. The server closes a WebSocket it has received nothing on for
	 * `timeout`; on the 2 s server that is any client that only listens.
	 */
	keepaliveMs?: number;
}): Client {
	const url = new URL("/collab", options.base);
	url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
	url.search = new URLSearchParams({
		client: options.client,
		run: options.run,
	}).toString();

	const doc = new Y.Doc();
	const stateless: string[] = [];
	const closeCodes: number[] = [];
	const provider = new HocuspocusProvider({
		url: url.toString(),
		name: options.room,
		document: doc,
		transports: ["websocket", "sse", "polling"],
		connectTimeout: 3000,
		onStateless: ({ payload }) => {
			stateless.push(
				payload.length > 100 ? `${payload.length} characters` : payload,
			);
		},
		onClose: ({ event }) => {
			closeCodes.push(event.code);
		},
	});

	const keepalive = options.keepaliveMs
		? setInterval(() => provider.sendStateless("keepalive"), options.keepaliveMs)
		: undefined;

	return {
		provider,
		doc,
		stateless,
		closeCodes,
		transport: () => provider.configuration.websocketProvider.transport,
		destroy: () => {
			clearInterval(keepalive);
			provider.destroy();
		},
	};
}

/** HARNESS_URL / HARNESS_STRICT_URL from mise.toml, with their defaults. */
export const HARNESS_URL = process.env.HARNESS_URL ?? "http://localhost:8080";
export const HARNESS_STRICT_URL =
	process.env.HARNESS_STRICT_URL ?? "http://localhost:8081";
