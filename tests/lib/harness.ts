// Shared by the smoke (Playwright) and stress (node:test) tests.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

/** One line of nginx's `harness` log format (nginx/nginx.conf). */
export interface Entry {
	time: string;
	port: number;
	client: string;
	run: string;
	method: string;
	/** `hp_transport` of an HTTP transport request, empty otherwise. */
	transport: string;
	/** The Upgrade header: `websocket` for a WebSocket handshake. */
	upgrade: string;
	status: number;
	bytes: number;
	seconds: number;
}

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

const ACCESS_LOG = fileURLToPath(
	new URL("../../artifacts/nginx/access.log", import.meta.url),
);

/** A fresh run id: tags the room names and the access log lines of one test. */
export function newRun(): string {
	return randomBytes(4).toString("hex");
}

/**
 * The access log lines of `run`. nginx writes a line when a request ends, so
 * a WebSocket or an event stream shows up once its client has closed it.
 */
export function accessLog(run: string): Entry[] {
	if (!existsSync(ACCESS_LOG)) {
		return [];
	}
	return readFileSync(ACCESS_LOG, "utf8")
		.split("\n")
		.filter((line) => line.includes(`"run":"${run}"`))
		.map((line) => {
			const raw = JSON.parse(line);
			return {
				...raw,
				port: Number(raw.port),
				status: Number(raw.status),
				bytes: Number(raw.bytes),
				seconds: Number(raw.seconds),
			};
		})
		.filter((entry: Entry) => entry.run === run);
}

/**
 * Polls `check` until it returns something truthy and returns that. A check
 * may also throw (an assertion, say): on timeout the last error is rethrown,
 * or an error with the last value.
 */
export async function until<T>(
	check: () => T | Promise<T>,
	timeoutMs = 30_000,
	everyMs = 100,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		let failure: unknown;
		try {
			const value = await check();
			if (value) {
				return value;
			}
			failure = new Error(
				`not true after ${timeoutMs} ms, last value: ${JSON.stringify(value)}`,
			);
		} catch (error) {
			failure = error;
		}
		if (Date.now() >= deadline) {
			throw failure;
		}
		await sleep(everyMs);
	}
}

/**
 * `docker compose` in the harness directory. Asynchronous: clients keep
 * receiving while docker waits.
 */
export async function compose(...args: string[]): Promise<string> {
	const { stdout } = await promisify(execFile)("docker", ["compose", ...args], {
		cwd: ROOT,
	});
	return stdout;
}
