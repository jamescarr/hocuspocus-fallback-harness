// A raw client for the HTTP transports: the frames of the protocol and the
// requests of a session, without the provider, so a test can see what nginx
// and the server send on the wire. Parameter and event names are written out
// here on purpose: they are what nginx's switches match on.
import { randomUUID } from "node:crypto";
import { writeAuthentication } from "@hocuspocus/common";
import type { HttpTransportOpenPayload } from "@hocuspocus/common";
import * as encoding from "lib0/encoding";

/** The first frame of a session: authenticate to `documentName` with "token". */
export function authFrame(documentName: string): Uint8Array {
	const encoder = encoding.createEncoder();
	encoding.writeVarString(encoder, documentName);
	encoding.writeVarUint(encoder, 2); // MessageType.Auth
	writeAuthentication(encoder, "token");
	return encoding.toUint8Array(encoder);
}

/** `/collab` on `base` with the client name, the run and `parameters`. */
export function collabUrl(
	base: string,
	client: string,
	run: string,
	parameters: Record<string, string> = {},
): URL {
	const url = new URL("/collab", base);
	url.search = new URLSearchParams({ client, run, ...parameters }).toString();
	return url;
}

/** The payload of the `hp-open` event in `text`, once it is there. */
export function openEvent(text: string): HttpTransportOpenPayload | undefined {
	const opened = /event: hp-open\ndata: (.*)\n/.exec(text);
	return opened ? (JSON.parse(opened[1]!) as HttpTransportOpenPayload) : undefined;
}

export interface Poll {
	/** 0 when the request got no answer before the timeout. */
	status: number;
	/** Ids of the messages in the answer. */
	ids: number[];
	/** Base64 of each message, in the order of `ids`. */
	data: string[];
}

export interface PollingSession {
	key: string;
	/** Sends frames as sequence `sequence`; resolves the status. */
	post(sequence: number, frames: Uint8Array[]): Promise<number>;
	/** Downloads what follows `cursor`, for at most `timeoutMs`. */
	poll(cursor: number, timeoutMs: number): Promise<Poll>;
	/** Acknowledges up to `cursor`; resolves the status. */
	ping(cursor: number): Promise<number>;
	/** Sends `cursor` with a wrong key; resolves the status. */
	wrongKey(cursor: number): Promise<number>;
	/** Closes the session; resolves the status. */
	close(): Promise<number>;
}

/**
 * Opens a long-polling session. The opening GET answers with `hp-open` at
 * once and then holds for pending data or a heartbeat, so this reads until
 * `hp-open` has arrived and stops there.
 */
export async function openPolling(
	base: string,
	client: string,
	run: string,
): Promise<PollingSession> {
	const sid = randomUUID();
	const at = (parameters: Record<string, string>) =>
		collabUrl(base, client, run, { hp_sid: sid, ...parameters });

	const response = await fetch(at({ hp_transport: "polling" }));
	const reader = response.body!.getReader();
	const decoder = new TextDecoder();
	let text = "";
	let opened = openEvent(text);
	while (!opened) {
		const { value, done } = await reader.read();
		if (done) {
			throw new Error(`no hp-open in ${JSON.stringify(text)}`);
		}
		text += decoder.decode(value, { stream: true });
		opened = openEvent(text);
	}
	await reader.cancel();
	const { key } = opened;

	const send = async (
		parameters: Record<string, string>,
		body: string,
	): Promise<number> => {
		const answer = await fetch(at(parameters), { method: "POST", body });
		await answer.arrayBuffer();
		return answer.status;
	};

	return {
		key,
		post: (sequence, frames) =>
			send(
				{ hp_seq: String(sequence), hp_cursor: "0" },
				[
					key,
					...frames.map((frame) => Buffer.from(frame).toString("base64")),
				].join("\n"),
			),
		poll: async (cursor, timeoutMs) => {
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), timeoutMs);
			let status = 0;
			let body = "";
			try {
				const answer = await fetch(
					at({ hp_transport: "polling", hp_cursor: String(cursor) }),
					{ method: "POST", body: key, signal: controller.signal },
				);
				status = answer.status;
				const answerReader = answer.body!.getReader();
				const answerDecoder = new TextDecoder();
				for (;;) {
					const { value, done } = await answerReader.read();
					if (done) {
						break;
					}
					body += answerDecoder.decode(value, { stream: true });
				}
			} catch (error) {
				// The timeout ends a long poll; what arrived before it counts.
				if (!controller.signal.aborted) {
					throw error;
				}
			} finally {
				clearTimeout(timer);
			}
			const blocks = [...body.matchAll(/^id: (\d+)\ndata: (.*)$/gm)];
			return {
				status,
				ids: blocks.map((block) => Number(block[1])),
				data: blocks.map((block) => block[2]!),
			};
		},
		ping: (cursor) => send({ hp_cursor: String(cursor) }, key),
		wrongKey: (cursor) =>
			send({ hp_cursor: String(cursor) }, "0".repeat(key.length)),
		close: () => send({ hp_close: "1" }, key),
	};
}

/** An event stream that is read in the background. One `readUntil` or `readToEnd` at a time. */
export interface EventStream {
	sessionId: string;
	/** Resolves with the response once its headers arrived. */
	ready: Promise<Response>;
	/** Everything received so far. */
	text(): string;
	/** Resolves once `predicate(text())` holds; rejects after `timeoutMs`, or when the stream ends first. */
	readUntil(predicate: (text: string) => boolean, timeoutMs: number): Promise<void>;
	/** Resolves when the body ends; rejects after `timeoutMs` or on a failure. */
	readToEnd(timeoutMs: number): Promise<void>;
	abort(): void;
}

/** Opens an event stream and returns at once; the body is read in the background. */
export function openStream(
	base: string,
	client: string,
	run: string,
): EventStream {
	const sessionId = randomUUID();
	const controller = new AbortController();
	const ready = fetch(
		collabUrl(base, client, run, {
			hp_sid: sessionId,
			hp_transport: "sse",
		}),
		{ signal: controller.signal },
	);

	const decoder = new TextDecoder();
	let buffer = "";
	let done = false;
	let failure: unknown;
	let notify: (() => void) | undefined;

	void (async () => {
		try {
			const response = await ready;
			const reader = response.body!.getReader();
			for (;;) {
				const { value, done: ended } = await reader.read();
				if (ended) {
					break;
				}
				buffer += decoder.decode(value, { stream: true });
				notify?.();
			}
		} catch (error) {
			failure = error;
		} finally {
			done = true;
			notify?.();
		}
	})();

	const wait = (
		resolveWhen: () => boolean,
		timeoutMs: number,
		what: string,
	): Promise<void> => {
		const { promise, resolve, reject } = Promise.withResolvers<void>();
		const attempt = () => {
			if (resolveWhen()) {
				clearTimeout(timer);
				notify = undefined;
				resolve();
			} else if (done) {
				clearTimeout(timer);
				notify = undefined;
				reject(failure ?? new Error(`the stream ended before ${what}`));
			}
		};
		const timer = setTimeout(() => {
			notify = undefined;
			reject(new Error(`${what} not seen within ${timeoutMs} ms`));
		}, timeoutMs);
		notify = attempt;
		attempt();
		return promise;
	};

	return {
		sessionId,
		ready,
		text: () => buffer,
		readUntil: (predicate, timeoutMs) =>
			wait(() => predicate(buffer), timeoutMs, "the predicate"),
		readToEnd: (timeoutMs) =>
			wait(() => done && failure === undefined, timeoutMs, "the end"),
		abort: () => controller.abort(),
	};
}
