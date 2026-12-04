// The Hocuspocus server under test: the PR's HTTP fallback transports on, no
// persistence. Stateless messages are the tests' way to make it send.
import { setTimeout as sleep } from "node:timers/promises";
import { Server } from "@hocuspocus/server";
import type { onRequestPayload, onStatelessPayload } from "@hocuspocus/server";

const BURST = /^burst:(\d+):(\d+):(\d+)$/;
const MAX_BURST_COUNT = 200;
const MAX_BURST_BYTES = 1_000_000;
// Loading a document takes a while, as a database fetch would: connections
// that arrive meanwhile have to wait for the same document (upstream's
// tests/server/onLoadDocument.ts does the same).
const LOAD_DELAY_MS = 200;

async function onLoadDocument() {
	await sleep(LOAD_DELAY_MS);
}

// `echo:<text>` broadcasts <text> to the document's connections;
// `burst:<count>:<bytes>:<intervalMs>` broadcasts <count> payloads of <bytes>
// characters, <intervalMs> apart. Anything else is ignored.
async function onStateless({ payload, document }: onStatelessPayload) {
	if (payload.startsWith("echo:")) {
		document.broadcastStateless(payload.slice("echo:".length));
		return;
	}

	const burst = BURST.exec(payload);
	if (!burst) {
		return;
	}
	const [count, bytes, intervalMs] = burst.slice(1).map(Number);
	if (count > MAX_BURST_COUNT || bytes > MAX_BURST_BYTES) {
		return;
	}

	const chunk = "x".repeat(bytes);
	let sent = 0;
	const send = () => {
		document.broadcastStateless(chunk);
		sent += 1;
		if (sent < count) {
			setTimeout(send, intervalMs);
		}
	};
	if (count > 0) {
		send();
	}
}

// GET /_harness/stats: the documents in memory with their connection counts,
// and the connection count of the instance.
async function onRequest({ request, response, instance }: onRequestPayload) {
	if (!request.url?.startsWith("/_harness/stats")) {
		return;
	}
	response.writeHead(200, { "Content-Type": "application/json" });
	response.end(
		JSON.stringify({
			documents: Object.fromEntries(
				[...instance.documents].map(([name, document]) => [
					name,
					document.getConnectionsCount(),
				]),
			),
			connections: instance.getConnectionsCount(),
		}),
	);
	// An empty rejection keeps the default answer from being written.
	return Promise.reject();
}

new Server({
	port: 1234,
	address: "0.0.0.0",
	name: process.env.HARNESS_NAME ?? "collab",
	httpFallback: true,
	timeout: Number(process.env.HOCUSPOCUS_TIMEOUT ?? 60000),
	onLoadDocument,
	onStateless,
	onRequest,
}).listen();
