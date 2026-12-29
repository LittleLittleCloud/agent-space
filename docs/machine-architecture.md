# Machine Space architecture

How the machine space type ("Shared computer") is built: the site on Cloudflare, `MachineDO`, the connector `msc` on each computer and its backends, and the planned remote desktop. For the platform every type shares see [architecture.md](architecture.md); for the tools see [tools.md](tools.md).

## Architecture

![Machine Space components: the Worker and MachineDO on Cloudflare, msc and its backends on the computer](images/machine-architecture.svg)

Orange, dashed: the remote desktop, planned for phase 1 (see below). Everything else exists today.

- **Site:** `wrangler.machine.jsonc` deploys the same Worker as machine.littlelittlecloud.com, serving only machine spaces (`SPACE_TYPES`). Three kinds of routes: the web app's `/api` (`machineApi` in `src/spaces/machine/routes.ts`: list, add, pair, claim, remove; owners and admins), the MCP tools (`src/spaces/machine/index.ts`), and the connector's own routes (`connectorRoutes`: pairing, `check`, the `/connector/*` downloads from the `MSC` R2 bucket, and `/machines/:id/connect`), which use the machine secret and no session.
- **D1:** `machine` (secret hash, `host_info` and `settings` as the connector last reported them, `last_seen_at`) and `machine_request` (pairing that starts on the computer). Activity and the `machine_calls` meter go through the platform.
- **`MachineDO`** (`src/spaces/machine/do.ts`): one per machine (`idFromName(machineId)`). It holds the connector's WebSocket with the Hibernation API, so an idle machine costs nothing, and turns tool calls into request/response frames. It trusts its caller: the Worker checks the secret or the role first.
- **msc** (`msc/`, C#, its own version in `msc/VERSION`): one per-user service per computer (launchd, systemd or the Startup folder). It dials out to `MachineDO` and answers on that one connection; the computer opens no port.
- **Modes** (msc 0.24; `MachineSettings.Mode`, `msc set mode container|host`): where all of the space's work happens on a computer. **container** (the default, needs Docker): commands, a desktop (computer use and the remote desktop) and Chrome (browser use), always, all in one hardened container per machine; its settings are network and GPU. **host**: directly on the computer, for a VM or a dedicated computer; shell, computer and browser are each off until the person there turns them on (`msc set shell|computer|browser on [--for N]`), and with shell off it runs no commands at all. Switching turns all of host mode's switches off, so nothing allowed in one mode carries over. One never falls back to the other.
- **Backends** (`IExecutionBackend` in `msc/src/AgentSpace.Msc/Backends.cs`): `docker` serves container mode, `host` serves host mode (ids unchanged in `hello`).
- **Computer and browser use in host mode:** cua's computer-server (`CuaComputer.cs`, on 127.0.0.1 at a random port, only fixed mouse, keyboard and screenshot commands) and ego lite (`EgoBrowser.cs`). Each needs a grant in `~/.agent-space/local.json` that only the person at the computer gives (`msc set computer|browser on [--for N]`). In container mode they are the container's own (`IExecutionBackend.Computer` / `.Browser`), never the host's.

### Key decisions

| Topic | Decision |
| --- | --- |
| Who decides | The computer. The mode, network, GPU, shared folders and host mode's switches are chosen there (`msc set`, `msc share`) and reported in `hello`; the space only shows them. `PATCH …/machines/:id` refuses settings. |
| Connection | msc dials out (WebSocket to `/machines/:id/connect`, `Authorization: Bearer <secret>`). One connector per machine: a new connection closes the old one. |
| Liveness | msc sends the text `ping` every 30 s; `MachineDO` answers `pong` through `setWebSocketAutoResponse`, without waking up. An alarm every 2 minutes closes a socket silent for 3 minutes (a sleeping laptop leaves a half-open TCP connection) and updates `last_seen_at`. |
| Pairing | A one-time code (8 Crockford base32 characters, 40 bits, 10 minutes), either from the space page (`msc pair <CODE>`) or from the computer (`msc pair` shows a code the owner enters). Rate limited per address and per user. The secret is shown once; D1 keeps its hash. |
| Roles | `status` viewer; `exec`, `exec_output`, `exec_kill`, `diagnose` member; `power`, `computer`, `browser` admin. Re-checked on every call. |
| Isolation | The work container runs `--read-only`, `--cap-drop ALL`, `--security-opt no-new-privileges`, as a non-root user, with `/workspace`, `/jobs`, a home volume and `/shares/<name>` (read-only unless shared with `--write`), and `--network none` when network is off. |
| Jobs | Every `exec` is a job folder (`~/.agent-space/jobs/<id>`, mounted at `/jobs`) written by `msc jobrun`: the work image carries the Linux msc of the connector's own version (copied from itself on Linux, otherwise the published release of that version), so the Docker and `host` backends share one job runner; at most 4 run at once. A job that outlives `wait` keeps running; when it ends msc sends `job_finished` and the object writes an activity with `notify: true`, so the other members get a push. Only the runner writes how a job ended, so msc checks at start, every minute and when all 4 are taken that the runners are still there, and marks a job whose runner is gone as `lost`; `exec_kill` ends a runner that hangs and writes `killed` itself, or fails when it can't confirm the end. |
| Metering | Each relayed call adds one `machine_calls` to the usage meter. |
| Distribution | CI puts each msc version's binaries in R2 under `msc/<version>/`, then points `msc/latest.json` at it; `/connector/download/:target` serves the newest one. |

### Order of a call

`executeTool` → the tool (`resolveMachine`, role) → `callMachine` (meter) → `MachineDO.call(method, params, timeout)` → `{ type: "request" }` on the WebSocket → msc `Connection.Handle` → backend or capability → `{ type: "response" }` → back the same way. A dropped socket or a timeout comes back as `unavailable` with `reason`, never as a hung call.

| Frame | Direction | Carries |
| --- | --- | --- |
| `request` | object → msc | `id`, `method` (`status`, `exec`, `exec_output`, `exec_kill`, `power`, `diagnose`, `computer`, `browser`), `params` |
| `response` | msc → object | `result`, or `error: { code, message }`; an unknown method is `unsupported` |
| `hello` | msc → object | host facts, shares, backends, settings, and `computer` / `browser` (`"host"`, `"vm"` or `"container"`) and `desktop` while they are on; sent again on every change |
| `job_finished` | msc → object | a background job's end, with who started it |
| `config` | object → msc | stored settings on connect; only connectors before msc 0.13 read it |

The shapes are in `src/spaces/machine/protocol.ts`; msc mirrors them.

## Remote desktop

Phase 1 (msc 0.22) adds a desktop **inside the work container**, which agents drive through the existing `computer` tool and every member can watch in the browser; owners and admins can take over its mouse and keyboard. Phase 2 starts with browser use in the container (msc 0.23, below); the host's own desktop comes later.

- **Protocol:** VNC (RFB) end to end; the browser runs noVNC 1.7 (MPL-2.0, vendored in `public/machine/novnc/`) on the page `/spaces/:id/desktop?machine=…` (a hidden web view, opened from the machine's card).
- **Always there in container mode** (msc 0.24; in 0.22–0.23 it was `msc set desktop on`). `hello` reports `desktop: "container"` and `computer: "container"`. The container runs the desktop image; the desktop starts on the first computer action or remote desktop session (`desktop.sh`, idempotent) and then runs as long as the container (closing it would close the agent's windows), so a computer that never uses it pays only the image size.
- **Nothing listens outside the container.** msc reaches VNC with `docker exec -i <container> socat - TCP:127.0.0.1:<port>`, records sound with `docker exec … parec` while a viewer has it on, and drives mouse, keyboard and screenshots with `docker exec … msc desktop`. This also works with the network off.
- **View-only is enforced in the container**: two VNC servers run on loopback, 5900 for control (TigerVNC's Xvnc, which is also the X server) and 5901 view-only (x11vnc `-viewonly` on the same display). A viewer's session goes to 5901; an owner's or admin's to 5900, and the page sends input only after they press 接管 (take over), which the server records (`controlledBy`). Nothing parses RFB in msc or the relay, and no password exists or leaves the computer: who may watch is decided by the space.
- **Channels:** every message on a session's socket starts with one byte naming its channel, 0 VNC (both ways), 1 audio (to the viewer: PCM s16le mono 24 kHz, chunks of 50 ms), 2 control (from the viewer: JSON, `{"audio": true|false}`). The relay passes bytes through; msc (`ContainerDesktop.Channel`) and the page (`DeskChannel`, handed to noVNC as its socket) split them.
- **Clipboard:** Xvnc syncs it with the controlling session (RFB cut text, extended clipboard for UTF-8): what is copied on the desktop shows in the page's clipboard panel and, if the browser allows it, in the viewer's clipboard; text sent from the panel (or read from the viewer's clipboard on click, once the browser grants it) is pasted there with Ctrl+V. The view-only port neither takes nor sends it.
- **Sound:** PulseAudio in the container with one virtual output (`desk`, `PULSE_SERVER=unix:/tmp/pulse/native`). Off until a viewer turns it on in the page; msc records the output's monitor only then, skips silent chunks (exact zeros), and the shell around `parec` ends it when its stdin closes (stopping a `docker exec` doesn't stop what runs in the container). About 384 kbit/s while something plays.
- **Phones:** noVNC turns taps and swipes into the mouse (tap: click, two-finger tap: right click, two-finger swipe: scroll). A canvas never brings up a phone's keyboard, so on touch screens the page shows a Keyboard button that focuses a hidden input; each change of its text is sent as the difference (backspaces, then key presses by keysym; composed text once composition ends), the way noVNC's own client does.
- **Measured** (preview site, viewer and computer on one Mac, 110 ms to the site): a key press shows on screen in 119 ms (median; 90% under 213 ms); Xvnc streams updates without waiting for a request, so a constantly changing screen runs at the 30 frames/s cap (`-FrameRate 30`; uncapped it was 53 frames/s at about 17 Mbit/s); an unchanging screen sends nothing; sound adds about 380 kbit/s while playing and the page keeps 150 ms queued, since 1 chunk in 100 arrived more than 230 ms late. Tool calls took as long with a viewer as without.
- **Resolution:** fixed at 1280×800 (`DESKTOP_SIZE`), so the agent's screenshots keep one size; the page scales it to fit.
- **Flow:** `POST /api/spaces/:id/machines/:mid/desktop` (any member; the role picks the mode) → `MachineDO` stores a single-use ticket (60 s) and returns it → the browser opens `/machines/:mid/desktop/view` with the ticket as a WebSocket subprotocol (`binary, <token>`, so it stays out of URLs and logs) → `MachineDO` sends `desktop_open { sid, mode }` on the control socket → msc dials `/machines/:mid/desktop/:sid/connect` with the machine secret and pipes VNC through it. VNC speaks first, so nothing is buffered while msc dials in. Either side closing closes the other; a session ends after 1 hour, or after 30 s if msc never dials in.
- **Relay in `MachineDO`** (option A below): sockets carry tags (`control`, and `desk:<sid>` with `view` or `msc`), only the control socket is replaced on reconnect, and binary frames go to the peer before the JSON path. The relay is in `desktop-relay.ts`, wrapped so an error closes only that session.
- **Takeover:** while someone has the mouse and keyboard, the `computer` tool refuses input actions (screenshots still work) and `status` shows `controlledBy`. The `desktop` tool returns the page's link and, with a reason, notifies the members, for steps an agent hands to a person (signing in, a captcha).
- **Records:** opening, taking over, handing back and closing (with how long it was open) are activity entries. Each session is metered as `desktop_seconds` (billed) and `machine_do_seconds` / `machine_do_messages` (recorded; the control socket's messages are counted too). A 44-second session on a mostly still screen was 130 messages.

### Desktop image

`msc/image/desktop/` builds on the local work image (`FROM ${BASE}`, tag `agentspace-desktop:<hash of the work tag and these files>`), so it is only built where the desktop is turned on. Measured on arm64 (work image 1.03 GB):

| Variant | Image | Added |
| --- | --- | --- |
| XFCE + cua computer-server (first prototype) | 2.43 GB | +1.40 GB |
| cua in a builder stage without its optional Playwright, no scrot, dpkg path-exclude, CJK fallback font | 1.74 GB | +0.71 GB |
| … and Mesa removed (Xvfb only links libGL; drops LLVM) | 1.49 GB | +0.46 GB |
| … and jwm + xterm instead of openbox (imlib2 pulls in ghostscript) | 1.39 GB | +0.36 GB |
| xdotool + a Pillow-only screenshot helper instead of cua | 1.22 GB | +0.19 GB |
| msc desktop (XTest and XGetImage in msc) instead of xdotool and Pillow | | +0.16 GB |
| **Xvnc (clipboard) instead of Xvfb + x11vnc for control, PulseAudio with its ALSA plugins' video codecs, systemd and iso-codes removed (shipped)** | 1.25 GB | **+0.22 GB** |

Findings that shaped it: cua's computer-server exits silently at import without `xrandr`/`xset` (PyMonCtl), and its `type_text` (pynput) does not reach xterm, while XTest input does (Chinese included). x11vnc 0.9.16 receives a viewer's clipboard but never sets the X selection; Xvnc 1.13 syncs it both ways. PulseAudio's packaging pulls in libasound2-plugins and through it libavcodec and a dozen video codecs (~58 MB), plus systemd and iso-codes (~39 MB), none of which the daemon uses. The running desktop (Xvnc, jwm, x11vnc, PulseAudio) uses about 70 MB of memory; a screenshot through `docker exec` takes about 0.1 s and is a PNG of 10–50 KB at 1280×800 for a desktop like this one.

### Computer use in the container

The container's `computer` tool is our own implementation, `msc desktop` (`X11Desktop.cs`, run by `ContainerComputer` with `docker exec`, one action per call), with what it covers modeled on cua-spacesd's `ComputerService` for the parts msc's `computer` method sends: click (left, right, middle; 1–3 times), move, drag (in steps), scroll on both axes, type any Unicode text (characters missing from the key map go on spare keycodes for the call, as xdotool does), keys and combinations by the names agents use (`enter`, `pagedown`, `cmd+s`, `ctrl+shift+t`, F1–F24, one character), and screenshots as PNG (a small encoder of its own). It uses libX11 and libXtst directly, so the image needs no xdotool or Python packages. The display is 1280×800, so screenshot pixels are screen pixels. A stopped desktop is started again on the next action. `RealDockerTests` (CI, x64 and arm64) types ASCII symbols and Chinese into xterm and checks the file, and checks pointer, screenshot and both VNC ports.

What was evaluated:

| Option | License | Finding |
| --- | --- | --- |
| cua-spacesd 0.21 (cua's new daemon; gRPC `cua.env.v1`) | **FSL-1.1-MIT** (MIT only two years after each release; no "Competing Use") | Works in the hardened container: XTest input reaches xterm, Chinese included; structured keys and screenshots; ~63 MB of memory; the glibc build is 130 MB (the static musl build has no desktop services). Process and Filesystem services can't be turned off. **Not used: the license rules out shipping it in a commercial service like ours.** |
| cua computer-server 0.3 (Python) | MIT | No longer developed by cua; exits silently without `xrandr`/`xset`; `type_text` doesn't reach xterm; ~1 GB with its dependencies. |
| Bytebot's bytebotd (nut.js) | Apache-2.0 | Archived in 2025; a whole Node/NestJS service. |
| E2B Desktop | Apache-2.0 | A client SDK; inside the sandbox it runs xdotool and scrot. |
| Anthropic computer-use-demo | MIT | xdotool directly. |

No maintained open-source daemon replaces cua-spacesd; the open projects all use xdotool (XTest) and a screenshot, which is what the desktop image already has.

### Browser use in the container

Container mode has Chrome on the container's desktop for the `browser` tool (msc 0.24; in 0.23 it was `msc set browser on`); `hello` reports `browser: "container"`. The agent's page is on the remote desktop, so members watch it, and `browser handoff` returns the remote desktop's link (and notifies the members, like `desktop` with a reason) for a person to sign in or solve a captcha there.

- **Which Chrome:** Google's Chrome for Testing, the build Playwright and Puppeteer download: free to use under Google's terms (not open source), x64 and arm64. msc downloads a pinned version (`Chrome.Version`, checked against a SHA-256 per architecture) on the computer the first time the browser tool is used, never ships it, keeps it in `~/.agent-space/cache/chrome/<version>` and trims it (only English and Chinese UI languages, no Widevine). That folder is mounted read-only into the container at `/opt/chrome`, so Chrome's arrival needs no image build or recreated container; until it is there (about 210 MB to download), the browser tool waits up to 40 s and then answers that Chrome is still downloading, and the agent tries again. Ubuntu's Chromium is a snap, which can't run in a container, and Google's regular Chrome has no Linux arm64 build. Most cloud browsers for agents (Browserbase, Steel, Browserless) run Chrome too; desktop demos usually ship Firefox because it is an apt package, but the browser tool's refs, clicks and `evaluate` fit Chrome's DevTools protocol.
- **Size:** the libraries Chrome needs come from apt in the desktop image (about 90 MB, and libgbm1 stays), so every container-mode image has them; Chrome itself (367 MB unpacked) is only on computers that used the browser, in the cache, not in the image.
- **Driving it:** `msc browser` inside the container (`CdpBrowser.cs`, run by `ContainerBrowser` with `docker exec`, one action per call) talks to Chrome's DevTools port on the container's 127.0.0.1, so nothing listens outside the container. It starts Chrome on first use (`--no-sandbox`: the container is the sandbox; `--test-type` and `--hide-crash-restore-bubble` against bars about that and about the recreated container), sized to the 1280×800 desktop; Chrome keeps running with the desktop, and its profile lives in the home volume, so sign-ins survive a recreated container. The "Chrome for Testing" bar stays (Google offers no switch for it).
- **Snapshot:** Chrome's accessibility tree (`Accessibility.getFullAXTree`), one line per role and name, with `@<backend node id>` on interactive elements, so refs stay valid across calls without msc keeping state. By default only what is in view (layout boxes from `DOMSnapshot.captureSnapshot` against the visual viewport), with a hint when the page continues below; `full: true` for all of it. Text is written as is (not `\u` escapes).
- **Actions:** click moves and presses the real mouse at the element's centre after scrolling it into view (`Input.dispatchMouseEvent`); fill focuses, selects and inserts text (`Input.insertText`, any language), or picks a list option by value or text; wait polls a selector or `text=…`; screenshot is the page as PNG; evaluate runs in the page (awaiting promises); finish closes every page but a blank one.
- **Measured** (local server, this Mac): open about 0.2–0.35 s, snapshot about 0.13 s, click 0.4 s, screenshot 0.16 s, handoff 0.13 s, through the space's tool API. Download and image build the first time: about 35 s on a fast connection.
- **Tests:** `RealDockerTests.DrivesChromeInTheContainer` (CI, x64 and arm64, network off: the pages are `data:` URLs) checks the snapshot's refs and viewport, typing Chinese, a list, a real click, clearing a field, wait, errors for a missing element, evaluate, screenshot, handoff, finish, and that the profile is in the home volume.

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

**Chosen for phase 1: A**, with the relay in its own module (`src/spaces/machine/desktop-relay.ts`) that `MachineDO` calls, wrapped so an error in it closes only the desktop sockets. One or two viewers per machine is far from any limit, and it needs no new class or migration. Move to B (the module becomes the class) if measurements show tool calls slowed by a stream, or when a machine needs several viewers, recording or WebRTC.
