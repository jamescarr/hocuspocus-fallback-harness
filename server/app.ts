// The backend: a health check and the canvas application's static files.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../web/dist/", import.meta.url));

const CONTENT_TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
};

function send(
	response: ServerResponse,
	status: number,
	type: string,
	body: string | Buffer,
) {
	response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-cache" });
	response.end(body);
}

const server = createServer(async (request, response) => {
	let path: string;
	try {
		path = decodeURIComponent((request.url ?? "/").split("?")[0]);
	} catch {
		send(response, 400, "text/plain", "Bad Request");
		return;
	}
	if (path.includes("..")) {
		send(response, 400, "text/plain", "Bad Request");
		return;
	}

	if (path === "/api/health") {
		send(response, 200, "application/json", JSON.stringify({ ok: true }));
		return;
	}

	const file = path === "/" ? "index.html" : path.slice(1);
	const type = CONTENT_TYPES[extname(file)];
	if (!type) {
		send(response, 404, "text/plain", "Not Found");
		return;
	}
	try {
		send(response, 200, type, await readFile(join(ROOT, file)));
	} catch {
		send(response, 404, "text/plain", "Not Found");
	}
});

server.listen(3000, "0.0.0.0", () => {
	console.log("app listening on 0.0.0.0:3000");
});

// PID 1 in its container: exit on the signal `docker compose stop` sends.
process.on("SIGTERM", () => server.close(() => process.exit(0)));
