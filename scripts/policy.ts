// The per-client transport switches: nginx/policy/{ws,sse,rate}.map, read by
// the maps of nginx/nginx.conf. Library for the tests, and the CLI behind
// `mise run policy`.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type Preset = "open" | "no-ws" | "no-ws-no-sse" | "no-ws-buffered-sse";
type MapName = "ws" | "sse" | "rate";
type Policies = Record<MapName, Map<string, string>>;

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MAP_NAMES: MapName[] = ["ws", "sse", "rate"];
const PRESETS: Record<Preset, { ws?: string; sse?: string }> = {
	open: {},
	"no-ws": { ws: "deny" },
	"no-ws-no-sse": { ws: "deny", sse: "deny" },
	"no-ws-buffered-sse": { ws: "deny", sse: "buffer" },
};
const DEFAULTS: Record<MapName, [string, string][]> = {
	ws: [
		["bob", "deny"],
		["carol", "deny"],
	],
	sse: [["carol", "deny"]],
	rate: [],
};
const CLIENT = /^[a-z0-9-]{1,32}$/;
const USAGE = `usage: policy set <client> <preset> [--rate <bytes per second>]
       policy show
       policy reset
presets: ${Object.keys(PRESETS).join(", ")}
client:  ${CLIENT.source}`;

function mapPath(name: MapName): string {
	return `${ROOT}nginx/policy/${name}.map`;
}

function readText(): Record<MapName, string> {
	const text = {} as Record<MapName, string>;
	for (const name of MAP_NAMES) {
		text[name] = readFileSync(mapPath(name), "utf8");
	}
	return text;
}

function parse(text: string): Map<string, string> {
	const entries = new Map<string, string>();
	for (const line of text.split("\n")) {
		const match = /^\s*(\S+)\s+([^;\s]+)\s*;\s*$/.exec(line);
		if (match) {
			entries.set(match[1], match[2]);
		}
	}
	return entries;
}

function format(entries: Map<string, string>): string {
	return [...entries]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([client, value]) => `${client} ${value};\n`)
		.join("");
}

function readPolicies(): Policies {
	const text = readText();
	return {
		ws: parse(text.ws),
		sse: parse(text.sse),
		rate: parse(text.rate),
	};
}

// Where compose.yaml mounts nginx/.
const NGINX_CONF = "/etc/nginx/harness/nginx.conf";

function docker(script: string): void {
	execFileSync(
		"docker",
		["compose", "exec", "-T", "nginx", "sh", "-c", script],
		{ cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] },
	);
}

/**
 * Validates the configuration, then reloads nginx and waits until the old
 * worker has exited: from then on new requests see the new policy, and the
 * connections the old worker held (cut after `worker_shutdown_timeout`) are
 * gone.
 */
export function reloadNginx(): void {
	docker(`nginx -t -q -c ${NGINX_CONF}`);
	docker(`
		old=$(ps -o pid,args | awk '/[n]ginx: worker process/ { print $1 }')
		nginx -s reload -c ${NGINX_CONF}
		for i in $(seq 1 100); do
			alive=0
			for pid in $old; do [ -d /proc/$pid ] && alive=1; done
			[ $alive = 0 ] && exit 0
			sleep 0.1
		done
		echo "the old nginx worker did not exit" >&2
		exit 1
	`);
}

/** Writes the three map files, restoring them when nginx rejects the result. */
function apply(policies: Policies): void {
	const previous = readText();
	for (const name of MAP_NAMES) {
		writeFileSync(mapPath(name), format(policies[name]));
	}
	try {
		reloadNginx();
	} catch (error) {
		for (const name of MAP_NAMES) {
			writeFileSync(mapPath(name), previous[name]);
		}
		throw error;
	}
}

function assertClient(client: string): void {
	if (!CLIENT.test(client)) {
		throw new UsageError(`invalid client name: ${client}`);
	}
}

class UsageError extends Error {}

/** Gives `client` the transports of `preset` and, unless omitted or 0, a rate limit in bytes/s. */
export function setPolicy(client: string, preset: Preset, rate?: number): void {
	assertClient(client);
	if (!Object.hasOwn(PRESETS, preset)) {
		throw new UsageError(`unknown preset: ${preset}`);
	}
	if (rate !== undefined && !(Number.isInteger(rate) && rate >= 0)) {
		throw new UsageError(`rate must be a non-negative integer: ${rate}`);
	}

	const policies = readPolicies();
	const { ws, sse } = PRESETS[preset];
	for (const [name, value] of [
		["ws", ws],
		["sse", sse],
		["rate", rate ? String(rate) : undefined],
	] as [MapName, string | undefined][]) {
		if (value === undefined) {
			policies[name].delete(client);
		} else {
			policies[name].set(client, value);
		}
	}
	apply(policies);
}

/** Restores the demo defaults: bob without WebSocket, carol without WebSocket and SSE. */
export function resetPolicies(): void {
	apply({
		ws: new Map(DEFAULTS.ws),
		sse: new Map(DEFAULTS.sse),
		rate: new Map(DEFAULTS.rate),
	});
}

/** The explicit entries as a table: client, ws, sse, rate. */
export function showPolicies(): string {
	const policies = readPolicies();
	const clients = [
		...new Set(MAP_NAMES.flatMap((name) => [...policies[name].keys()])),
	].sort();
	const rows = [
		["client", "ws", "sse", "rate"],
		...clients.map((client) => [
			client,
			policies.ws.get(client) ?? "allow",
			policies.sse.get(client) ?? "allow",
			policies.rate.get(client) ?? "-",
		]),
	];
	const widths = rows[0].map((_, column) =>
		Math.max(...rows.map((row) => row[column].length)),
	);
	const table = rows
		.map((row) =>
			row
				.map((cell, column) => cell.padEnd(widths[column]))
				.join("  ")
				.trimEnd(),
		)
		.join("\n");
	return `${table}
other clients: ws allow, sse allow; by prefix: sse-* ws deny; poll-* ws deny, sse deny; buf-* ws deny, sse buffer`;
}

function main(args: string[]): number {
	const [command, ...rest] = args;
	try {
		if (command === "show" && rest.length === 0) {
			console.log(showPolicies());
			return 0;
		}
		if (command === "reset" && rest.length === 0) {
			resetPolicies();
			console.log(showPolicies());
			return 0;
		}
		if (command === "set" && (rest.length === 2 || rest.length === 4)) {
			const [client, preset, flag, value] = rest;
			let rate: number | undefined;
			if (flag !== undefined) {
				if (flag !== "--rate" || !/^\d+$/.test(value)) {
					throw new UsageError(`invalid rate option: ${flag} ${value}`);
				}
				rate = Number(value);
			}
			setPolicy(client, preset as Preset, rate);
			console.log(showPolicies());
			return 0;
		}
		throw new UsageError("");
	} catch (error) {
		if (error instanceof UsageError) {
			if (error.message) {
				console.error(error.message);
			}
			console.error(USAGE);
			return 2;
		}
		// execFileSync errors carry the command's stderr.
		const stderr =
			error instanceof Error && "stderr" in error && error.stderr
				? String(error.stderr).trim()
				: "";
		console.error(stderr || String(error instanceof Error ? error.message : error));
		return 1;
	}
}

if (import.meta.main) {
	process.exitCode = main(process.argv.slice(2));
}
