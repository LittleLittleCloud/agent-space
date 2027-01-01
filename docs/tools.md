# Agent tools

Every tool an agent can call, by space type, with the minimum role it needs. Each type is served by its own site: App spaces by appspace.littlelittlecloud.com, baby logs (feeding) by feed.littlelittlecloud.com, shared computers (machine) by machine.littlelittlecloud.com. A site's root `/mcp` serves its own type. Roles are `owner` > `admin` > `member` > `viewer`.

Platform tools: `list_spaces`, `set_default_space`, `create_space`, `call_space_tool` (root only), `get_space`, `get_activity`.

`create_space` makes a space of any type, owned by the connection's user. It refuses a second space with the same type and name, so a retry is safe. MCP clients read the tool list once, so the tools of a type the user did not have before stay invisible until they reconnect; `create_space` therefore returns the new space's tools with their schemas, and `call_space_tool` runs them by name, with the same role checks.

## Feeding tools

| Tool | Role | Purpose |
| --- | --- | --- |
| `log_feed` | member | breast left/right, bottle (breast milk/formula), solids; amount in ml or oz, how long it took in minutes |
| `log_diaper` | member | wet / dirty / both, optional amount of each (small / normal / large) |
| `log_sleep` | member | start / end |
| `log_jaundice` | member | bilirubin reading in mg/dL or μmol/L, skin meter (TcB) or blood test (TSB) |
| `log_weight` | member | weight (g / kg / lb / oz), optional length and head circumference |
| `log_bath` | member | bath time, optional duration in minutes |
| `log_height` | member | height (cm / in), optional head circumference |
| `log_head` | member | head circumference on its own (cm / in) |
| `log_outdoor` | member | time outdoors: start and duration in minutes |
| `set_birth_info` | admin | birth date, time and weight (stored in space settings) |
| `import_events` | member | bulk-import up to 1000 past entries; duplicates skipped, atomic or per-row, `dryRun`; one undo reverts it |
| `update_event` | member (own) / admin (anyone's) | correct an entry |
| `delete_event` | member (own) / admin | soft delete |
| `undo_last` | member | revert the caller's latest change (a whole import counts as one); repeat to walk back |
| `list_events` | viewer | filtered, newest first |
| `summarize` | viewer | day or last N hours: totals, minutes outdoors, time since last feed/diaper/bath, sleeping now, latest weight and change since birth weight, latest height, latest head circumference, latest bilirubin with trend and age in hours, album photos and videos added in the last 7 days |
| `get_milestones` | viewer | growth guide for the baby's age (or a given month): milestones, activities, notes, see-a-doctor warning signs, each with its sources |
| `set_display_settings` | admin | what the web app shows: `showOutdoorTime` (outdoor card and column on the trends page) |
| `set_guide_settings` | admin | turn the growth guide on or off; choose its sources (`nhc`, `cdc`, `aap`, `who`, `common`) |
| `get_agenda` | viewer | a day's growth to-dos (daily, weekly, this stage) and who did them; first times list their album photos, which count as done |
| `check_agenda_item` / `uncheck_agenda_item` | member (own) / admin | tick a to-do off (or back on); first-time items take `happenedOn` |
| `add_agenda_item` | member | the family's own to-do (text, date, optional time, repeat daily / weekly); shows from 3 days before, stays until checked off |
| `update_agenda_item` / `delete_agenda_item` | member (own) / admin | change or delete a family to-do |
| `add_photo` | member | one small photo inline as base64 (≤ 5 MB) into the family album, with caption, time and milestone |
| `add_video` | member | one short video inline as base64 (≤ 5 MB; MP4, MOV or WebM), optionally with a cover image, into the album |
| `add_photos` | member | up to 20 photos and videos the caller uploaded in the web app, as one activity row; a video may name an uploaded image as its cover (`posterBlobId`) |
| `list_photos` | viewer | album photos and videos newest first (metadata, no images; `media` is `photo` or `video`, videos have `durationMs`), by date range, milestone or `media`, paged |
| `get_photo` | viewer | up to 4 album items as images (display size) plus their metadata; a video comes as its cover, if it has one |
| `get_upload_page` | member | link to the album upload page, for photos and videos (≤ 500 MB) too large to pass inline |
| `set_video_poster` | member (no cover yet) / own or admin (replace) | a video's cover, an uploaded image (`posterBlobId`) or one inline; the old cover is released. Its own activity type, which `undo_last` skips |
| `update_photo` / `delete_photo` | member (own) / admin | change a photo's or video's caption, time or milestone (`first_*` guide items); soft delete releases its files (a video and its cover), `undo_last` restores them within 30 days |

The album page uploads a video in parts (see Files in `docs/architecture.md`) and takes its cover itself: a frame near the start, drawn to a canvas in the browser, uploaded as an image (on phones the video plays muted for a moment out of sight, since iOS Safari loads no frames otherwise). A video still without a cover gets one the first time a member's browser shows a frame of it in the album (`set_video_poster`). A video's time comes from its MP4/MOV creation time, else the file's date. Members play it in the album and can download any photo or video.

### Growth guide and reminders

The guide's content (`src/spaces/feeding/guide/`) has been professionally reviewed. Every item names its sources; an item shows when at least one of its sources is enabled for the space. Babies born 3+ weeks before `dueDate` use corrected age.

Reminders are a platform capability: a type implements the optional `SpaceType.reminders(ctx, window)` and lists its `reminderKinds`. The 5-minute cron (`sweepReminders`) asks each space for reminders due since its last sweep and stores them in `reminder`, whose `(space_id, key)` primary key deduplicates; the queue delivers them to every member, skipping muted spaces, kinds a member turned off and quiet hours. Reminders write no activity. Feeding sends: `month` and `daily` (09:00), `nudge` (16:00), `checkup` (7 days ahead), `selfcheck`, `warning` (NHC warning signs), `weight`, `solids` and `safety` (12:00), each line tagged with its sources, and `custom` for family to-dos (20:00 the day before, and an hour before their time or 09:00 on the day).

## Machine tools

A machine space holds computers its owner paired. Each computer runs the **connector** `msc` (`msc/`, a C# Native AOT program), which keeps a WebSocket open to that machine's Durable Object (`MachineDO`, Hibernation API, so an idle machine costs nothing). The Worker checks roles and records activity, then calls the DO, which relays the call to the connector. Where the work happens is the computer's **mode** (msc 0.24): `container` (the default, the `docker` backend: commands, a desktop and Chrome, all in the work container) or `host` (the `host` backend, below). A machine's settings are chosen only at the computer, since msc 0.13: `msc set mode container|host`, `msc set network|gpu on|off` and `msc set memory|cpus <value>|auto` (msc 0.25; auto is 75% of the memory Docker has and all its CPUs but one: `docker info`, which under Docker Desktop is its VM, not the computer) in container mode and `msc set shell|computer|browser on|off` in host mode (or msc's own screen). Before 0.24, `msc allow shell` / `msc deny shell` chose the backend; they still work as aliases. msc reports them in hello (`HostInfo.settings`), the server stores them as the machine's settings, and the space page and `status` only show them. The same goes for computer and browser use (`HostInfo.computer` / `HostInfo.browser`: `"container"` in container mode, `"host"` in host mode while on; msc sends hello again when they change): the card shows them, as unknown for connectors before 0.10; `PATCH /api/spaces/:id/machines/:id` accepts a new name but answers 400 to `settings`. Connectors before 0.13 still get the stored settings in a `config` frame on connect. `docker` is a work container built from `msc/image` (`ubuntu:24.04` with git, Python 3, Node LTS, ripgrep, jq and build tools; base image pinned by digest; machines with the GPU setting are started with `--gpus all`, so the container sees the host GPU driver): read-only root, no capabilities, non-root, memory/CPU/pid limits, mounts only `~/AgentSpace/<name>` (as `/workspace`), the job files and a home volume. The image also carries the Linux msc of the connector's own version (copied from msc itself on Linux, otherwise the published release, fetched with `/connector/download/linux-<arch>?version=<v>`; `AGENTSPACE_LINUX_MSC` points at a local build), and every job runs with `msc jobrun` there, as on the `host` backend: one runner for both, no Python script. In container mode nothing from the space runs on the host, and since msc 0.26 `power` acts on the work container only (reboot restarts it, shutdown stops it until the next call; sleep and lock are refused): only host mode powers the computer itself. What the agents can use is reported in hello since msc 0.25, by mode: `HostInfo.limits` (`scope: "container"` with the container's memory and CPUs, or `scope: "host"` with the whole computer) and `HostInfo.disk` (MB: the image, home volume and shared folder, measured every ten minutes with `docker system df -v`, and the computer's free space). The card and `status` show them.

**Several machines on one computer (msc 0.27).** A computer can hold several instances, each paired on its own (its own machine id and secret, so the server sees ordinary machines and nothing in `MachineDO` changes): at most one in host mode and any number in container mode, possibly in different spaces or servers. `~/.agent-space/instances/<name>/` holds each one's `config.json`, `local.json`, `state.json` and jobs; the binary, caches (Chrome, the Linux msc), the image build folder and the log stay shared at the root. `msc pair --container [--name <name>]` / `--host` adds one (`-i <name>` pairs one again), `msc instances`, `msc remove <name>` (also the terminal UI's Remove page; the shared folder and the container's home volume stay) and `msc rename` manage them, and commands about one take `-i <name>` (status and doctor show them all). An instance's mode is fixed once there are several (`msc set mode` refuses). The service's `msc run` starts one child process per instance (`AGENT_SPACE_INSTANCE`), starts and stops them as instances come and go, restarts one that fails after 10 s, and the children end with it (their stdin is a pipe from it). Image builds and the Chrome download take a lock in `~/.agent-space` so one instance does them. Automatic container limits are split evenly among the container instances (a change recreates the containers once their jobs end); the GPU is on for one container at a time unless each sets `msc set gpu shared`. Hello carries `computerKey` (a hash of a random id in `computer.json` and the server); the server stores it hashed again with the space, so `status` (`sameComputerAs`) and the cards group a space's machines on one computer but can't match machines across spaces. A host instance with shell on can reach the other instances' files and pairings, so turning it on (and pairing a host next to others) asks first, and the terminal UI shows a warning while it is on. A pre-0.27 pairing moves into `instances/default` (`host` for host mode) on first run, leaving a root `config.json` marked removed for older versions.

**Host mode (`host` backend).** For a VM or a dedicated computer, where the machine itself is the sandbox: `msc set mode host`, then each of shell, computer and browser is turned on separately at the computer (`msc set shell|computer|browser on [--for <minutes>]`, grants in `~/.agent-space/local.json`, never settable from the space); switching modes turns them all off. With shell on, commands run on the computer as the user msc runs as, with no container, starting in `~/AgentSpace/<name>`; with shell off the computer runs no commands at all (`exec` answers that it is off, `settings.shell` is false and the card says so), so it can lend only its screen or browser. There is no container in host mode. msc 0.12+ supports it on macOS, Linux and Windows. Jobs use the same `msc jobrun` as the container (bash with job control on macOS and Linux, so each command has its own process group and exec_kill signals all of it; on Windows the command is written to a `.ps1` and run with PowerShell 7 (`pwsh -File`), with an exit code that follows the last statement like bash, and exec_kill ends pwsh's process tree; same 50 MB output cap). On Windows `msc set shell on` needs pwsh installed. Pairing doesn't require Docker: without it, switch to host mode. The intended setup for computer and browser use without touching the owner's own desktop is a macOS VM (UTM or Tart, auto-login) with its own msc, paired as a separate computer.

| Tool | Role | Purpose |
| --- | --- | --- |
| `status` | viewer | machines and whether they are online; for one machine, container state, host load and running jobs |
| `exec` | member | run a bash command; returns output and exit code if it ends within `wait` (default 30 s), else a `jobId` while it keeps running |
| `exec_output` | member | read a job's output from an offset, long-polling up to 20 s |
| `exec_kill` | member | stop a job |
| `power` | admin | container mode: restart or stop the work container; host mode: reboot, shut down, sleep or lock the computer (`confirm: true`) |
| `diagnose` | member | checks Docker, the container (exec, network, GPU), shares, disk, the server connection and recent log lines, each with a hint; offline machines get what the server knows |
| `computer` | admin | screen, mouse and keyboard (Anthropic computer-use actions: `screenshot`, `left_click`, `type`, `key`, `scroll`, …); screenshots come back as images |
| `browser` | admin | Chrome on the container's desktop (container mode), or a browser Space in ego lite (host mode, `msc set browser on`): `open`, `goto`, `snapshot` (page text with `@ref`s), `click`, `fill`, `wait`, `screenshot`, `evaluate`, `handoff` (in the container: returns the remote desktop link), `finish` |

Jobs that went to the background notify the members when they end. At most 4 run at once per machine; output beyond 50 MB keeps its tail; finished jobs are kept 7 days.

**Getting the connector.** msc has its own version (`msc/VERSION`). Every change under `msc/` builds one binary per platform (`osx-arm64`, `osx-x64`, `linux-x64`, `linux-arm64`, `win-x64`, `win-arm64`; `.github/workflows/msc.yml`); pull requests keep them as workflow artifacts for trying out, and on `main` a version that isn't published yet is uploaded to the R2 bucket `agent-space-blobs`, in its own `msc/` folder, as `msc/<version>/msc-<target>`, after which `msc/latest.json` points at it. The site serves the latest one as `/connector/download/<target>` (streamed from the bucket, 503 before anything is published) and as one-line installers, `/connector/install.sh` and `/connector/install.ps1`, which download into `~/.agent-space/bin`, put `msc` on the PATH and run it with the given arguments.

**Pairing** works from either side; both trade a one-time code (10 minutes) for a machine secret (`~/.agent-space/config.json`, mode 0600; the server keeps only its hash).

- From the web: the owner or an admin adds a computer on the space page and gets a command to run on it, e.g. `curl -fsSL https://machine.littlelittlecloud.com/connector/install.sh | sh -s -- pair <CODE> --server https://machine.littlelittlecloud.com` (PowerShell variant on the page).
- From the computer: `msc pair --server <url>` (or the same installer without a code) asks `POST /machines/requests` for a code and shows it; the owner or an admin enters it under Add a computer (`POST /api/spaces/:id/machines/claim`); the connector polls and receives the secret once.

Pairing is rate limited with Cloudflare's Workers Rate Limiting binding (`PAIRING_LIMIT` in `wrangler.jsonc`, 10 per minute per key): `POST /machines/pair` and `POST /machines/requests` per client address, claims per signed-in user. Past the limit they answer 429 with `Retry-After`; `msc` waits once and retries.

`pair` then builds the image and installs a per-user service that runs `~/.agent-space/bin/msc run` (launchd, systemd user unit, or on Windows a login item in the user's Startup folder, no admin rights). It needs Docker. `msc install` reinstalls the service for an existing pairing, `msc restart` restarts it, `msc uninstall` removes the service, container and pairing and keeps the machine's folder. `msc update` moves to the latest published msc version (`GET /connector/latest`, from the bucket's `latest.json`): it downloads it, checks that it runs, swaps it in, restarts the service and reports success only once the service runs the new version (the service writes its process id and version to `~/.agent-space/service.txt`). On Windows, where msc stops its own service, it finds the running one by who holds `supervise.lock` (Restart Manager), not by its name or pid file, and says which process is in the way when it can't be stopped; the terminal UI and `msc doctor` offer the same when a newer one exists, and the space page shows owners the command. `msc doctor` runs the same checks as the `diagnose` tool, plus the service and connection; the running connector writes `~/.agent-space/state.json` for it. Run without arguments, `msc` opens a terminal UI (RazorConsole, mouse supported): status, pairing, shared folders, doctor and the log. Computers that still run the old npx connector keep working; running the installer once switches them, keeping the pairing, image and container.

**Computer and browser use.** In container mode always on, in the container (below). In host mode off unless the person at the computer turns them on there, never from the space: `msc set computer|browser on [--for <minutes>]` (or the terminal UI), `msc set computer|browser off` to stop; the grant lives in `~/.agent-space/local.json` and is tied to the pairing. The connector reports `computer` / `browser` in hello (`"container"`, `"host"`, or `"vm"` once a VM backend exists), which `status` shows. Computer use runs cua's computer-server (`allow` installs `cua-computer-server==0.3.46` with `fastapi<0.144`, which it needs but does not declare, using uv into `~/.agent-space/cua`), started on 127.0.0.1 at a random port on the first call and stopped after 10 idle minutes; msc forwards only the mouse, keyboard and screenshot commands. computer-server's own scaling covers only its MCP endpoint, so msc scales itself: screenshots are made at most 1280 wide in the screen's shape (JPEG, with the venv's Pillow) and coordinates are mapped to screen points (on macOS read from CoreGraphics). On macOS, Screen Recording and Accessibility are checked against the process responsible for computer-server, which is msc itself when it runs as the service (or the terminal app when msc runs in one), not the Python binary; `msc doctor` reports both from msc's side, and a refused screenshot names the msc binary to allow. `MSC_REAL_CUA=1 dotnet test` and `MSC_REAL_EGO=1 dotnet test` run the opt-in tests against the real computer-server and ego lite. Browser use runs `ego-browser nodejs` with scripts msc writes from the fixed actions (one Space per machine, kept in `~/.agent-space/browser.json`); only `evaluate`'s expression comes from the caller, and it runs inside the page. On the host both act with the owner's own desktop and logins, so the terminal UI shows when the space used them in the last minute, with a Stop button. Container-mode machines get them from the container's desktop only: `computer` (`"container"`) and Chrome there for `browser` (`"container"`; Chrome for Testing, downloaded on the computer the first time it is used; see `docs/machine-architecture.md`), never the host's grants.

**Desktop in the container and the remote desktop (msc 0.22+).** Container mode's image (since msc 0.24 always; before, `msc set desktop on`) is the work image plus a desktop layer (Xvnc, x11vnc, jwm, xterm, PulseAudio and Chrome's libraries, about 310 MB more, built on the computer); the desktop starts on first use. Then `computer` acts on that desktop (`host.computer` is `"container"`, ahead of any host grant), through `msc desktop` inside the container, and `status` shows `desktop: "container"`. Every member can watch it from the machine's card (Open remote desktop: noVNC over the machine's Durable Object, no port opened on the computer); owners and admins can take over the mouse and keyboard, and while they have it `computer` refuses input actions with a `conflict` error (screenshots still work) and `status` shows `desktop.controlledBy`. The `desktop` tool (members) returns the viewer link; with `reason` it notifies the members, for steps a person must do (signing in, a captcha). The page syncs the clipboard with whoever has taken over and plays the desktop's sound once a viewer turns it on; on a touch screen, taps and swipes act as the mouse and a Keyboard button brings up the phone's keyboard for typing there. The screen stays 1280×800. Sessions end after an hour and are metered as `desktop_seconds`. Details in [machine-architecture.md](machine-architecture.md#remote-desktop).

**Shared folders.** The owner can let the container see existing folders, chosen only on the computer itself: `msc share <folder> [--name <name>] [--write]` mounts it at `/shares/<name>`, read-only unless `--write`; `unshare <name>` and `shares` remove and list. Drives, the home folder (or a parent of it) and credential folders (`~/.ssh`, `~/.aws`, `~/.config`, `~/.docker`, `~/.agent-space`) are refused. The running connector notices the change, re-reports its shares and recreates the container once no job is running. msc tests: `npm run test:msc` (`dotnet test`, .NET 11 SDK; no Docker needed).

## App tools

An app space is one small app: two files the owner's agent writes, `actions.js` (what it can do) and `index.html` (its page), and the state it keeps. Members use the page on the web, and their agents use the actions. How it runs: [architecture.md › User code](architecture.md#user-code).

| Tool | Role | Purpose |
| --- | --- | --- |
| `list_actions` | viewer | the actions the caller may run, with their argument schemas; the app's version, its page's version (0: no page) and runs used today; for a scheduled action also its next and last run and why that failed |
| `call_action` | viewer, then the action's own `minRole` | runs an action; an activity line only when it changed the state |
| `get_state` | viewer | stored values by key or prefix, with `stateSeq` to see whether anything changed |
| `upload_file` | member | stores an image, audio file, PDF or video passed inline (≤ 5 MB) and returns a `fileId` to hand to an action |
| `set_icon` | admin | the small image next to the app's name in the list of spaces and the menus: an image inline (`file`), one already uploaded (`fileId`), or `remove`. Also on the space's settings page |
| `get_file` | viewer | a file by id: images are shown to the agent, other kinds come as a link |
| `read_app_file` / `write_app_file` | owner | the live source of either file; publishing replaces it at once, `actions.js` only after a check that it loads (`expectedVersion` guards against overwriting someone else's). With `draft: true`, `index.html` is kept as a draft instead, and the result has a `previewUrl` only the owner can open |
| `publish_draft` | owner | makes the draft of the page live; refused if there is a newer draft than the one named. The preview has a button for it too |

```js
export const vote = {
  description: "Vote for an option",
  minRole: "member", // viewer / member (default) / admin / owner
  input: { type: "object", properties: { option: { type: "string" } }, required: ["option"] },
  async run({ option }, ctx) {
    const votes = (await ctx.state.get("votes")) ?? {};
    votes[option] = (votes[option] ?? 0) + 1;
    await ctx.state.set("votes", votes);
    return votes;
  },
};
```

`ctx` has `viewer` (`{ userId, name, role }`), `timezone` (the space's), `state` (`get`, `set`, `delete`, `list(prefix, { limit })`), `files`, `fetch`, and for scheduled runs `scheduledFor` and `notify`.

**Files.** Images and videos (≤ 20 MB from the page), audio and PDF (≤ 10 MB). The page or `upload_file` stores the file and gets an id; an action decides what happens to it and never sees its content:

| | |
| --- | --- |
| `await ctx.files.attach(id)` | keeps the file and makes it visible to every member; returns `{ id, kind, mime, bytes, width, height }`. The first time, only for the person who uploaded it. Without it the file is deleted after 24 hours |
| `await ctx.files.release(id)` | lets it go: deleted after 30 days unless attached again |
| `await ctx.files.get(id)` | the same details, or `null` |

Like state, these count only if the action succeeds. At most 200 calls per action.

**Schedules.** An action with `schedule: { daily: "21:00" }` (the space's time zone) or `{ everyMinutes: 60 }` (a multiple of 5, 15–1440) next to `description` also runs by itself, whether or not anyone has the page open:

```js
export const summary = {
  description: "The day's spending",
  schedule: { daily: "21:00" },
  async run(args, ctx) {
    const now = ctx.scheduledFor ?? new Date(); // null when a member runs it
    const day = now.toLocaleDateString("en-CA", { timeZone: ctx.timezone });
    const spent = (await ctx.state.get(`spent:${day}`)) ?? 0;
    await ctx.state.set(`summary:${day}`, spent);
    ctx.notify({ title: "Today", body: `Spent ${spent}` });
  },
};
```

- `ctx.viewer` is `null` on a scheduled run, and it leaves no activity line. The action must work without arguments.
- A run starts up to 5 minutes late. Of several missed times only the latest runs. At most 5 scheduled actions per app; their runs are paid from the owner's credit like any other.
- What a run saves to the state is saved once per planned time. A request it sends with `ctx.fetch` can, rarely, be sent twice.
- `ctx.notify({ title, body })` pushes to every member once the run succeeded (80 and 300 characters, one per run; mute, quiet hours and the reminder switch apply). It does nothing when a member runs the action.
- After 5 failures in a row the schedule pauses and members are told once; publishing `actions.js` starts it again. The Actions tab shows the schedule, the next and last run and the error.

`ctx.fetch(url, { method, headers, body })` returns a normal `Response`. It reaches only the hosts the action lists, e.g. `hosts: ["api.example.com"]` next to `description`: https, GET, HEAD, POST, PUT, PATCH or DELETE, 60 requests and 20 s per call, 2 MB per response, 10,000 requests a day. `list_actions` and the space's Actions tab show each action's hosts.

Limits: 256 KB of code, 512 KB of page, 64 KB per value, 10 MB of state, 50,000 changed values per UTC day. Runs (action calls and publishes) have no daily limit: they are paid from the space owner's credit, and the app pauses while that is used up. Input schemas may not use `pattern` or `$ref`: they are evaluated outside the sandbox.

The page is one self-contained file (inline styles and scripts, `data:` images, no network, no `localStorage`) with `window.app`:

| | |
| --- | --- |
| `app.viewer`, `app.locale` | who is looking: `{ userId, name, role }`, and their language |
| `await app.call(action, args)` | runs an action as the viewer; returns its result or throws its message |
| `await app.state({ keys })` or `({ prefix, limit })` | stored values, `{ key: value }` |
| `await app.upload(file)` | stores a `File` or `Blob` as the viewer (member or higher); returns `{ id, kind, mime, bytes, width, height }`. Pass the id to an action that attaches it |
| `await app.file(id, { size })` | a `blob:` URL for `img.src` or `audio.src`; `size: "thumb"` for a small image |
| `app.open(id)` | opens a file in a new tab, the way to show a PDF; call it directly in a click handler |
| `app.onChange(fn)` | calls `fn` within about a second after anyone changed the state (while the tab is visible), and once this page's own calls are done. Do not poll for changes: every `app.call` counts towards the app's daily runs |
