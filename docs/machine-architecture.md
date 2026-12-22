# Machine Space architecture

How the machine space type ("Shared computer") is built: the site on Cloudflare, `MachineDO`, the connector `msc` on each computer and its backends, and the planned remote desktop. For the platform every type shares see [architecture.md](architecture.md); for the tools see [tools.md](tools.md).

## Architecture

![Machine Space components: the Worker and MachineDO on Cloudflare, msc and its backends on the computer](images/machine-architecture.svg)

Orange, dashed: the remote desktop, planned for phase 1 (see below). Everything else exists today.

- **Site:** `wrangler.machine.jsonc` deploys the same Worker as machine.littlelittlecloud.com, serving only machine spaces (`SPACE_TYPES`). Three kinds of routes: the web app's `/api` (`machineApi` in `src/spaces/machine/routes.ts`: list, add, pair, claim, remove; owners and admins), the MCP tools (`src/spaces/machine/index.ts`), and the connector's own routes (`connectorRoutes`: pairing, `check`, the `/connector/*` downloads from the `MSC` R2 bucket, and `/machines/:id/connect`), which use the machine secret and no session.
- **D1:** `machine` (secret hash, `host_info` and `settings` as the connector last reported them, `last_seen_at`) and `machine_request` (pairing that starts on the computer). Activity and the `machine_calls` meter go through the platform.
- **`MachineDO`** (`src/spaces/machine/do.ts`): one per machine (`idFromName(machineId)`). It holds the connector's WebSocket with the Hibernation API, so an idle machine costs nothing, and turns tool calls into request/response frames. It trusts its caller: the Worker checks the secret or the role first.
- **msc** (`msc/`, C#, its own version in `msc/VERSION`): one per-user service per computer (launchd, systemd or the Startup folder). It dials out to `MachineDO` and answers on that one connection; the computer opens no port.
- **Backends** (`IExecutionBackend` in `msc/src/AgentSpace.Msc/Backends.cs`): `docker` (default) runs every command in one hardened container per machine; `host` runs them directly on the computer, only while the person there allows it (`msc allow shell`).
- **Computer and browser use on the host:** cua's computer-server (`CuaComputer.cs`, on 127.0.0.1 at a random port, only fixed mouse, keyboard and screenshot commands) and ego lite (`EgoBrowser.cs`). Each needs a grant in `~/.agent-space/local.json` that only the person at the computer gives (`msc allow computer|browser [--for N]`). A backend with a desktop of its own (`IExecutionBackend.Computer` / `.Browser`) is used before the host.

### Key decisions

| Topic | Decision |
| --- | --- |
| Who decides | The computer. Network, GPU, backend, shared folders and grants are chosen there (`msc set`, `msc share`, `msc allow`) and reported in `hello`; the space only shows them. `PATCH …/machines/:id` refuses settings. |
| Connection | msc dials out (WebSocket to `/machines/:id/connect`, `Authorization: Bearer <secret>`). One connector per machine: a new connection closes the old one. |
| Liveness | msc sends the text `ping` every 30 s; `MachineDO` answers `pong` through `setWebSocketAutoResponse`, without waking up. An alarm every 2 minutes closes a socket silent for 3 minutes (a sleeping laptop leaves a half-open TCP connection) and updates `last_seen_at`. |
| Pairing | A one-time code (8 Crockford base32 characters, 40 bits, 10 minutes), either from the space page (`msc pair <CODE>`) or from the computer (`msc pair` shows a code the owner enters). Rate limited per address and per user. The secret is shown once; D1 keeps its hash. |
| Roles | `status` viewer; `exec`, `exec_output`, `exec_kill`, `diagnose` member; `power`, `computer`, `browser` admin. Re-checked on every call. |
| Isolation | The work container runs `--read-only`, `--cap-drop ALL`, `--security-opt no-new-privileges`, as a non-root user, with `/workspace`, `/jobs`, a home volume and `/shares/<name>` (read-only unless shared with `--write`), and `--network none` when network is off. |
| Jobs | Every `exec` is a job folder (`~/.agent-space/jobs/<id>`, mounted at `/jobs`) written by `msc jobrun`: the work image carries the Linux msc of the connector's own version (copied from itself on Linux, otherwise the published release of that version), so the Docker and `host` backends share one job runner; at most 4 run at once. A job that outlives `wait` keeps running; when it ends msc sends `job_finished` and the object writes an activity with `notify: true`, so the other members get a push. |
| Metering | Each relayed call adds one `machine_calls` to the usage meter. |
| Distribution | CI puts each msc version's binaries in R2 under `msc/<version>/`, then points `msc/latest.json` at it; `/connector/download/:target` serves the newest one. |

### Order of a call

`executeTool` → the tool (`resolveMachine`, role) → `callMachine` (meter) → `MachineDO.call(method, params, timeout)` → `{ type: "request" }` on the WebSocket → msc `Connection.Handle` → backend or capability → `{ type: "response" }` → back the same way. A dropped socket or a timeout comes back as `unavailable` with `reason`, never as a hung call.

| Frame | Direction | Carries |
| --- | --- | --- |
| `request` | object → msc | `id`, `method` (`status`, `exec`, `exec_output`, `exec_kill`, `power`, `diagnose`, `computer`, `browser`), `params` |
| `response` | msc → object | `result`, or `error: { code, message }`; an unknown method is `unsupported` |
| `hello` | msc → object | host facts, shares, backends, settings, and `computer` / `browser` (`"host"` or `"vm"`) while they are on; sent again on every change |
| `job_finished` | msc → object | a background job's end, with who started it |
| `config` | object → msc | stored settings on connect; only connectors before msc 0.13 read it |

The shapes are in `src/spaces/machine/protocol.ts`; msc mirrors them.

## Remote desktop (planned)

Phase 1 adds a desktop **inside the work container**, which agents drive through the existing `computer` tool and owners and admins can watch and take over in the browser. Phase 2 adds browser use in the container and the host's own desktop.

- **Protocol:** VNC (RFB) end to end; the browser runs noVNC (MPL-2.0, served from `public/`).
- **Turned on at the computer**, like network and GPU (`msc set desktop on|off`); `hello` reports `desktop: "container"` and `computer: "container"`.
- **Nothing listens outside the container.** msc reaches x11vnc on `127.0.0.1:5900` with `docker exec -i <container> socat - TCP:127.0.0.1:5900`, and drives mouse, keyboard and screenshots through `docker exec` too (see below). This also works with the network off.
- **msc does the VNC handshake itself** and offers the viewer no authentication: who may watch is decided by the space (role and a one-time token), and no password leaves the computer.
- **Flow:** owner or admin opens the desktop → the Worker checks the role and `host_info.desktop`, makes a session id and a one-time viewer token → `desktop_open { sid }` goes to msc on the control socket → msc dials a second WebSocket for that session (machine secret) → bytes are relayed between the two until either side closes, the session's time runs out or no one watches.

### Desktop image

`msc/image/desktop/` builds on the local work image (`FROM ${BASE}`), so it is only built where the desktop is turned on. Measured on arm64 (work image 1.03 GB):

| Variant | Image | Added |
| --- | --- | --- |
| XFCE + cua computer-server (first prototype) | 2.43 GB | +1.40 GB |
| cua in a builder stage without its optional Playwright, no scrot, dpkg path-exclude, CJK fallback font | 1.74 GB | +0.71 GB |
| … and Mesa removed (Xvfb only links libGL; drops LLVM) | 1.49 GB | +0.46 GB |
| … and jwm + xterm instead of openbox (imlib2 pulls in ghostscript) | 1.39 GB | +0.36 GB |
| **xdotool + a Pillow-only screenshot helper instead of cua (chosen)** | **1.22 GB** | **+0.19 GB** |

Findings that shaped it: cua's computer-server exits silently at import without `xrandr`/`xset` (PyMonCtl), and its `type_text` (pynput) does not reach xterm, while xdotool does (with `LANG=C.UTF-8`, Chinese included). The running desktop uses about 30 MB of memory; a screenshot takes about 0.16 s and is a 30–50 KB JPEG at 1280×800.

### Computer use in the container

The container's `computer` tool is our own implementation, with its interface modeled on cua-spacesd's `ComputerService` for the parts we need: pointer (click with count and modifiers, move, down/up, drag, scroll), keyboard (type text, press a named key with modifiers, hotkey), screenshot (display or region, max size), every input answering how it was delivered, and coordinates that can be given in a screenshot's pixels. Input goes through XTest (xdotool in the prototype); since the image carries msc, it can become an msc subcommand run with `docker exec`, without a script of its own.

What was evaluated:

| Option | License | Finding |
| --- | --- | --- |
| cua-spacesd 0.21 (cua's new daemon; gRPC `cua.env.v1`) | **FSL-1.1-MIT** (MIT only two years after each release; no "Competing Use") | Works in the hardened container: XTest input reaches xterm, Chinese included; structured keys and screenshots; ~63 MB of memory; the glibc build is 130 MB (the static musl build has no desktop services). Process and Filesystem services can't be turned off. **Not used: the license rules out shipping it in a commercial service like ours.** |
| cua computer-server 0.3 (Python) | MIT | No longer developed by cua; exits silently without `xrandr`/`xset`; `type_text` doesn't reach xterm; ~1 GB with its dependencies. |
| Bytebot's bytebotd (nut.js) | Apache-2.0 | Archived in 2025; a whole Node/NestJS service. |
| E2B Desktop | Apache-2.0 | A client SDK; inside the sandbox it runs xdotool and scrot. |
| Anthropic computer-use-demo | MIT | xdotool directly. |

No maintained open-source daemon replaces cua-spacesd; the open projects all use xdotool (XTest) and a screenshot, which is what the desktop image already has.

### Reuse MachineDO or add a Durable Object

![Remote desktop relay: option A reuses MachineDO, option B adds a DesktopSessionDO per session](images/machine-desktop-relay.svg)

Both options use the same msc side (a second WebSocket per session) and the same browser side; they differ in which object pairs the two sockets.

| | A. Reuse `MachineDO` | B. New `DesktopSessionDO` (one per session) |
| --- | --- | --- |
| Code | Changes to `MachineDO`: accept sockets with tags (`control`, `desk:<sid>` + `msc` or `view`); `socket()` becomes `getWebSockets("control")[0]`; `fetch()` replaces only the `control` socket; `webSocketMessage` forwards a desk socket's bytes to its peer before the JSON path (which drops binary today); closing one side closes the other; the alarm also enforces session limits. | A new class of about 100 lines; `MachineDO` is unchanged (`desktop_open` is one more method through the generic `call()`). |
| Deploy | Nothing new. | A new binding and a `new_sqlite_classes` migration in every environment of `wrangler.machine.jsonc` and in `wrangler.jsonc` (dev and tests). Migrations are permanent: removing the class later takes a `deleted_classes` migration. |
| Setting up a session | One place: the object knows whether the connector is online, sends `desktop_open` itself and keeps the token. | Three steps across two objects: the Worker makes the sid, asks `MachineDO` to send `desktop_open`, and both sides connect to `DesktopSessionDO(sid)`, which keeps the token. |
| Failure | A reset of the object (memory limit, deploy, crash) also drops the control socket: calls in flight answer `unavailable`, msc reconnects, background jobs keep running on the computer. | Only the viewing session ends. |
| Load and latency | Frames and tool calls share one single-threaded object. Each forward is a copy with no `await`, so tool calls should wait milliseconds; to be measured. RFB is pull-based (noVNC asks for the next update after drawing one), so a slow viewer slows the stream instead of piling bytes up in the object. | Separate: tool calls are not affected by a stream. |
| Location | The object already runs near the computer (msc connected to it first). | Created near whichever side reaches it first. |
| Cost | The object stays awake while someone watches, then hibernates again. | About the same: `MachineDO` can hibernate while the session object is awake. Duration and WebSocket messages are billed the same way. |
| Later | Many viewers per machine, recording, or WebRTC signalling would keep growing `MachineDO`. | The natural place for them. |

**Recommendation for phase 1: A**, with the relay in its own module (`src/spaces/machine/desktop-relay.ts`) that `MachineDO` calls, wrapped so an error in it closes only the desktop sockets. One or two viewers per machine is far from any limit, and it needs no new class or migration. Move to B (the module becomes the class) if measurements show tool calls slowed by a stream, or when a machine needs several viewers, recording or WebRTC.
