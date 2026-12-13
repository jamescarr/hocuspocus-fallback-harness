# hocuspocus-fallback-harness

A test harness for [ueberdosis/hocuspocus#1221](https://github.com/ueberdosis/hocuspocus/pull/1221), which adds server-sent events and long-polling as fallback transports for clients whose network blocks WebSockets.

A real nginx sits in front of a small canvas application and the Hocuspocus server built from the PR branch. Per-client switches in nginx refuse WebSockets, refuse event streams, buffer event streams, or slow a client down. Three browsers draw on one canvas, one over each transport, and the stress tests replay upstream's load-shaped tests through the same nginx.

Pinned commit: [`jamescarr/hocuspocus@1e5d2ff`](https://github.com/jamescarr/hocuspocus/commit/1e5d2ffbc4d540d78819abce05db77be65eaf0bd) (branch `jamescarr/http-fallback`, the PR head), recorded in [`vendor/SOURCE.json`](vendor/SOURCE.json). `vendor/*.tgz` are `@hocuspocus/common`, `provider` and `server` packed from that commit. `mise run vendor` rebuilds them.

[![alice on WebSocket, bob on server-sent events, carol on long-polling draw on one canvas; then nginx refuses alice's WebSocket and she falls back to server-sent events](docs/demo.gif)](docs/demo.mp4)

The demo above ([MP4, 1920 px](docs/demo.mp4)): alice draws over WebSocket, bob over server-sent events, carol over long-polling, and each stroke grows on all three canvases. Then nginx starts refusing alice's WebSocket; her banner goes through "Connecting…" to "Fallback 1: server-sent events" and she keeps drawing. The banner at the top of each client shows the transport in use. `mise run record` records it again.

## Layout

```mermaid
flowchart LR
  B["browsers (Playwright or yours)"] --> N8080
  C["Node clients (stress tests)"] --> N8080
  C --> N8081
  subgraph nginx
    N8080[":8080"]
    N8081[":8081"]
  end
  N8080 -- "/collab" --> collab["collab:1234<br/>Hocuspocus, timeout 60 s"]
  N8081 -- "/collab" --> strict["collab-strict:1234<br/>Hocuspocus, timeout 2 s"]
  N8080 -- "/" --> app["app:3000<br/>static canvas app"]
  N8081 -- "/" --> app
```

- `server/collab.ts`: `new Server({ httpFallback: true })`, no persistence. `onLoadDocument` waits 200 ms, like a database fetch. Stateless `echo:<text>` broadcasts `<text>`; `burst:<count>:<bytes>:<ms>` broadcasts `<count>` payloads. `GET /_harness/stats` (through nginx: `/collab-stats`) lists the documents and their connection counts.
- `server/app.ts`: `node:http`, `/api/health` and the files of `web/dist`.
- `web/`: the canvas (Vite, vanilla TypeScript, Yjs). `/?client=<name>` is one client, with a banner at the top naming its transport: green for WebSocket, amber for fallback 1 (server-sent events), red for fallback 2 (long-polling). `/wall.html` shows alice, bob and carol side by side.
- `nginx/`: `nginx.conf`, `collab-location.conf` (the only place transports are blocked) and `policy/{ws,sse,rate}.map`.
- Only nginx publishes ports, so every client goes through it.

## Running it

Needs Docker with Compose, [mise](https://mise.jdx.dev), `jq` (for `stack:test`), and free ports 8080 and 8081.

```sh
mise trust && mise install
mise run demo   # starts the stack and opens http://localhost:8080/wall.html
mise run all    # smoke, stress, upstream:test
```

| Task | What it does |
|---|---|
| `setup` | `pnpm install --frozen-lockfile` and Playwright's Chromium |
| `vendor` | rebuild `vendor/*.tgz` from the pinned commit, or from `HOCUSPOCUS_REPO`/`HOCUSPOCUS_REF`, then refresh the lockfile |
| `up` / `down` / `logs` | `docker compose up -d --build --wait` / `down -v` / `logs -f` |
| `policy` | `policy set <client> <preset> [--rate <n>]`, `policy show`, `policy reset` |
| `demo` | reset the switches, print the client URLs, open the wall |
| `smoke` | the three Playwright specs below (needs `setup`, `up`) |
| `stress` | the six `node:test` files below (needs `setup`, `up`) |
| `tier:baseline` … `tier:fallback` | the five tiers described below (each needs `setup`, `up`) |
| `stack:test [substring…]` | walk the branches of `stack.json`, see below |
| `upstream:test` | upstream's own fallback and load-shaped ava tests, unchanged, at the pinned commit, or at `HOCUSPOCUS_REF` |
| `record` | record the demo on the wall to `docs/demo.mp4` and `docs/demo.gif` (ffmpeg from PATH, or the `linuxserver/ffmpeg` image) |
| `typecheck` | `tsc` over the servers, scripts, tests and web app |
| `all` | `smoke`, `stress`, `upstream:test`, one after the other |

pnpm 11.20.0 comes from corepack (`packageManager` in `package.json`): on the machine this was built on, mise's aqua backend could not fetch sigstore's trust root (a TLS error) to verify that release.

## The switches

A client is whatever `?client=<name>` its collab URL carries (`^[a-z0-9-]{1,32}$`). The provider keeps the query string on every transport, and every request of the SSE transport, opening or resuming, carries `hp_transport=sse`, so nginx can tell the transports apart.

| Switch | nginx does | The provider ends on |
|---|---|---|
| `ws deny` | 403 to any request with `Upgrade: websocket` | sse |
| `sse deny` | 403 to any request with `hp_transport=sse` | polling (with `ws deny`) |
| `sse buffer` | buffers the event stream, ignoring `X-Accel-Buffering: no`; nothing reaches the client | polling after `connectTimeout` (with `ws deny`) |
| `rate N` | sends the HTTP transports' responses at N bytes/s | the same transport, on a slow link |

Presets for `mise run policy set`: `open`, `no-ws`, `no-ws-no-sse`, `no-ws-buffered-sse`. Defaults (`mise run policy reset`): bob `no-ws`, carol `no-ws-no-sse`, alice open. Names with a prefix get a policy without an entry: `sse-*` no WebSocket, `poll-*` no WebSocket and no SSE, `buf-*` no WebSocket and buffered SSE.

```sh
mise run policy set bob no-ws-no-sse   # bob moves from sse to polling within a few seconds
mise run policy set alice no-ws        # alice moves from websocket to sse
mise run policy reset
```

A change is applied with `nginx -s reload`, and `worker_shutdown_timeout 1s` cuts the old worker's connections after a second, so clients that are already connected are affected too. `scripts/policy.ts` waits for the old worker to exit before it returns.

Three things about nginx that the switches had to work around:

- **`limit_rate` does nothing for unbuffered responses**, and the server asks for streams and polls not to be buffered. A rate-limited client is therefore routed to `/_collab_slow`, which buffers in memory only (`proxy_max_temp_file_size 0`): what does not fit pushes back on the server, as a slow client would.
- **Buffering does not hold back a chunked response.** Over HTTP/1.1 to the upstream, nginx passes every chunk on as it arrives even with `proxy_buffering on`, so the probe comment got through and the client stayed on SSE. `/_collab_buffered` talks HTTP/1.0 to the upstream (nginx's default): the server then delimits the body by closing the connection, and nginx holds the partly filled buffer. The access log shows the swallowed stream as `499` with 0 bytes.
- **nginx resolves upstream names only when it starts or reloads.** nginx restarts when compose recreates a backend (`depends_on … restart: true`), and the shutdown test reloads it after restarting `collab-strict`.

`stall` and `drip` from upstream's in-process test proxy have no stock-nginx equivalent; `mise run upstream:test` covers them.

## Tests

### Smoke: three clients, one canvas (Playwright, `tests/smoke/`)

| Spec | Checks |
|---|---|
| `three-clients.spec.ts` | alice, bob and carol open the canvas with the default switches and end on `websocket`, `sse` and `polling`. Each draws a stroke with real mouse input; all three canvases show the same three strokes. Each sees the other two in awareness. No close events. The wall screenshot goes to `artifacts/three-clients.png`. The access log shows a `101` for alice only; a refused WebSocket and a `200` event stream for bob; a refused WebSocket, a refused event stream and `200` polls for carol. |
| `toggle.spec.ts` | dave and erin connect over WebSocket. dave's WebSocket is then refused: he moves to `sse` and erin is back on `websocket` after the reload cut her. Then his SSE is refused as well: he moves to `polling`. Strokes converge after every step. A reload with everything open puts him back on `websocket`. |
| `buffered-sse.spec.ts` | frank's event stream is buffered by nginx: he ends on `polling` and draws with alice. The access log shows the stream nginx swallowed (`499`, 0 bytes) and his polls. |

Videos of every browser are under `artifacts/playwright/`.

### Stress: upstream's load-shaped tests through nginx (`node:test`, `tests/stress/`)

Upstream has no stress, load or soak tests. These replicate its load-shaped tests with real clients going through nginx.

| File | Replicates | Scenario | Passes when |
|---|---|---|---|
| `simultaneous.test.ts` | [`onLoadDocument.ts:218`](https://github.com/jamescarr/hocuspocus/blob/1e5d2ffbc4d540d78819abce05db77be65eaf0bd/tests/server/onLoadDocument.ts#L218) | 30 clients (10 per transport) connect at once to a fresh room on :8080 and each inserts 100 items | all sync within 30 s on the transport their name implies; all hold the same 3000 items; the server holds one document for the room, with 30 connections |
| `fallback-matrix.test.ts` | [`transports.ts:103-124`](https://github.com/jamescarr/hocuspocus/blob/1e5d2ffbc4d540d78819abce05db77be65eaf0bd/tests/providerwebsocket/transports.ts#L103-L124) | `ws-a`, `sse-a`, `poll-a`, `buf-a` on :8080 | they end on `websocket`, `sse`, `polling`, `polling` |
| `ordering.test.ts` | [`httpTransports.ts:230`](https://github.com/jamescarr/hocuspocus/blob/1e5d2ffbc4d540d78819abce05db77be65eaf0bd/tests/provider/httpTransports.ts#L230) | one client per transport sends 500 `echo` messages back to back | each receives all 1500, every sender's messages in order and once; no close events |
| `slow-link.test.ts` | [`httpSlowLink.ts:63`](https://github.com/jamescarr/hocuspocus/blob/1e5d2ffbc4d540d78819abce05db77be65eaf0bd/tests/provider/httpSlowLink.ts#L63) | an SSE and a polling receiver at 250 kB/s; a WebSocket client sends `before`, 1 MB, then 14 ticks 150 ms apart | both receive exactly `before`, the 1 MB message, `tick 0` … `tick 13`; the 1 MB message takes each of them at least 2 s (proof the link is slow); no close events |
| `slow-reader.test.ts` | [`httpFallback.ts:392`](https://github.com/jamescarr/hocuspocus/blob/1e5d2ffbc4d540d78819abce05db77be65eaf0bd/tests/server/httpFallback.ts#L392), [`:423`](https://github.com/jamescarr/hocuspocus/blob/1e5d2ffbc4d540d78819abce05db77be65eaf0bd/tests/server/httpFallback.ts#L423) | on :8081 (`timeout` 2 s), a client at 20 kB/s, a healthy client of the same transport and a WebSocket sender that triggers 60 × 300 kB, 100 ms apart; once over SSE, once over polling | the slow client is closed with 4408 within 30 s; the other two receive all 60 payloads and no close event |
| `shutdown.test.ts` | [`httpFallback.ts:884`](https://github.com/jamescarr/hocuspocus/blob/1e5d2ffbc4d540d78819abce05db77be65eaf0bd/tests/server/httpFallback.ts#L884), [`:987`](https://github.com/jamescarr/hocuspocus/blob/1e5d2ffbc4d540d78819abce05db77be65eaf0bd/tests/server/httpFallback.ts#L987) | one client per transport on :8081 with 50 items; `docker compose stop collab-strict` (SIGTERM, `destroy()`), then `start` | the SSE and polling clients have seen 1001 by the time the container has stopped; after the restart all three sync again and hold the same 50 items |

Notes:

- **Slow link.** Behind nginx the server counts a message as delivered once nginx and the kernel buffers in between took it, so "the download takes longer than `timeout`" cannot be arranged from outside ([`HttpFallback.ts:313-319`](https://github.com/jamescarr/hocuspocus/blob/1e5d2ffbc4d540d78819abce05db77be65eaf0bd/packages/server/src/HttpFallback.ts#L313-L319)). `slow-link` runs against the 60 s `timeout` and checks order and completeness; the timeout property stays with upstream's in-process test, which `upstream:test` runs.
- **Clients on the 2 s server send a keepalive** (a stateless message the server ignores) every 500 ms. The server closes a WebSocket that has received nothing for `timeout` (`ClientConnection.check`, older than the PR), and the provider's awareness renewal every 15 s is far apart for 2 s. Upstream's slow-reader tests ping the same way.

### Upstream's own tests (`mise run upstream:test`)

Runs these files unchanged in a checkout of the pinned commit (`.cache/hocuspocus`): `tests/server/httpFallback.ts`, `tests/provider/httpTransports.ts`, `tests/provider/httpSlowLink.ts`, `tests/provider/httpBrowser.ts`, `tests/providerwebsocket/transports.ts`, `tests/server/destroy.ts`, `tests/server/onDestroy.ts`, `tests/server/destroyAfterFailedStore.ts`, `tests/server/onLoadDocument.ts`.

[![upstream-ci](https://github.com/jamescarr/hocuspocus-fallback-harness/actions/workflows/upstream-ci.yml/badge.svg)](https://github.com/jamescarr/hocuspocus-fallback-harness/actions/workflows/upstream-ci.yml)

`upstream-ci` runs hocuspocus' own CI jobs (the whole suite with Redis, and the build) for the pinned commit on ubuntu with Node 22 and 23.

## Testing another commit, or a stack of branches

`HOCUSPOCUS_REPO` and `HOCUSPOCUS_REF` (a branch or a full commit SHA) make `mise run vendor` and `mise run upstream:test` use that commit instead of the pinned one. `vendor` rewrites `vendor/*.tgz` and `pnpm-lock.yaml`; `git checkout -- vendor pnpm-lock.yaml` and `mise run setup` go back to the pin.

A build with only part of the PR cannot pass every test, so the tests come in tiers. Each tier needs what the tiers before it need:

| Task | Runs | The build needs |
|---|---|---|
| `tier:baseline` | `tests/baseline/`: two providers with default options sync over WebSocket through nginx | nothing of the PR |
| `tier:wire` | `tests/wire/`: a raw event stream and a raw long-polling session through nginx, without the provider; a buffered event stream delivers no probe | `httpFallback` on the server |
| `tier:shutdown` | `tests/shutdown/`: stopping `collab-strict` ends an open event stream with the 1001 close event | the server waiting for its responses at shutdown |
| `tier:transport` | the stress tests except `fallback-matrix`, with `HARNESS_TRANSPORTS=forced`: `sse-*` clients get `["sse"]`, `poll-*` clients `["polling"]`, every other client `["websocket"]` | the provider's HTTP transports |
| `tier:fallback` | `smoke` and `stress` as they are | the provider's fallback |

`stack.json` lists the six branches ueberdosis/hocuspocus#1221 was split into, bottom first, and the highest tier each has to pass. `mise run stack:test` vendors each branch in turn, starts the stack, runs every tier up to the branch's own and then upstream's test files that exist on it, and writes `artifacts/stack-report.md`. Arguments select layers by a part of their branch name (`mise run stack:test 3-server 4-provider`). `STACK_REPO` replaces the repository of `stack.json`, for example `STACK_REPO=file:///path/to/hocuspocus` for branches that are not pushed yet. The walk refuses to start with uncommitted changes in `vendor/` or `pnpm-lock.yaml`, puts both back when it ends, and exits 1 if any cell is `FAIL`. `mise run typecheck` is for the pinned commit: the lower layers lack the provider's transport types.

## First full run

2026-12-04, macOS 26 (arm64), Docker 29.8.2 (OrbStack), Node 24.23.0, nginx 1.30.8. `mise run all` exited 0 in 1 min 17 s:

| Suite | Result |
|---|---|
| smoke (Playwright) | 3 passed |
| stress (`node:test`) | 7 tests in 6 files passed |
| upstream:test (ava) | 111 tests passed |
