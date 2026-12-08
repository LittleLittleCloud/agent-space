# Agent Space

A SaaS for agents. People create a **space**, invite their family or team, and connect the space's MCP endpoint to whatever agent they use (Claude, ChatGPT, any MCP client). Everyone then uses the space by talking to their own agent; all agents read and write the same records.

Space types:

- **Baby feeding log**: whoever feeds the baby or changes a diaper tells their agent, and everyone else's agent (and the web app) sees it.
- **Shared computer** (`machine`): the owner pairs a computer; the members' agents run commands on it, inside a hardened Docker container that sees one shared folder.

## Architecture

```
agents (Claude, ChatGPT, …)          browser
        │                               │
  /mcp (root)  /mcp/spaces/:id     web app + /api
        └──────────────┬────────────────┘
               platform layer  ── OAuth & connections · membership & roles ·
                               ── executor (minRole, idempotency, seq, activity) · Web Push
                       │ ctx (space, actor, db)
               space type layer ── feeding: schema + 12 tools · machine: 5 tools + MachineDO
                       │
                   D1 (platform tables + type tables, all scoped by space_id)
```

- **Platform layer** (`src/platform`, `src/mcp`, `src/oauth.ts`, `src/push`) is shared by every space type: spaces, members, invitations, roles, agent connections, the MCP endpoints, the write executor, the activity log and push notifications.
- **Space types** (`src/spaces/<type>`) declare a settings schema, their own tables, and a list of tools with a `minRole`. Write tools return a *plan* (statements + result + activity); the platform executes it atomically with the seq increment, activity row and idempotency record. Adding a type = a folder plus one line in `src/spaces/registry.ts`, and for the web app a module `public/types/<type>.js` (see below).

### Key decisions

| Topic | Decision |
| --- | --- |
| Endpoints | Root `/mcp` covers every space the user belongs to (tools are prefixed `feeding_…`, `spaceId` optional). `/mcp/spaces/:id` is limited to one space (unprefixed tools). |
| Picking a space on root | explicit `spaceId` → the user's default for that type → the only space of that type → error `space_required` with candidates. |
| Identity | Agents act **as the user**: every connection is an OAuth grant bound to a user; all of a user's agents share that user's role. |
| Roles | `owner` > `admin` > `member` > `viewer`, re-checked on every call. Governance (invite, remove, roles, delete) is web-only, never an MCP tool. |
| Sync | The space is the single source of truth. Every write increments `space.seq` and writes an `activity` row; `get_activity(sinceSeq)` returns what changed. |
| Notifications | Web Push to the PWA (no native app). `activity` doubles as the outbox: a Queue dispatches it; a cron sweep re-enqueues anything not yet dispatched. The actor is never notified; per-space mute and quiet hours apply. |
| Writes | Idempotent via `clientRequestId`; correctable with `update_event`, `delete_event` (soft) and `undo_last`. |

## Web app

Server-rendered pages (`src/ui.tsx`) with plain ES modules on top, no build step. Mobile first: a top bar and bottom tabs on phones, a sidebar from 960px. Design tokens (colours per entry kind, light and dark) and shared components live in `public/styles.css`; `public/lib.js` has the helpers (API, i18n, time, sheet, toast, confirm).

| Path | Rendered by |
| --- | --- |
| `/spaces`, `/spaces/new`, `/settings` | platform (`src/ui.tsx`, `public/app.js`) |
| `/spaces/:id` (home), `/spaces/:id/<view>` for each of the type's `webViews` | the type's module, `public/types/<type>.js` (`views.home`, `views.<view>`) |
| `/spaces/:id/activity`, `/spaces/:id/settings` (family & settings) | platform (`public/space.js`) |

A type module exports `setup(ctx)`, `views` and optionally `cardFacts(spaceId, timeZone)` (live facts on the spaces list). It writes through the same tools agents use (`POST /api/spaces/:id/tools/:tool`).

## Languages (i18n)

Two locales, `zh-CN` and `en`, at two levels (`src/i18n`):

| Level | Decided by | Covers |
| --- | --- | --- |
| Viewer (app layer) | `locale` cookie (the 中文 / English switch in the sidebar and account menu), else `Accept-Language`, else English | web pages, the OAuth consent page, sign-in emails, browser strings |
| Space (space layer) | `space.locale`, chosen at creation (defaults to the creator's language), changeable by admins | activity lines, push notifications, invitation emails |

Space types localize through the contract: `displayName` and `description` are `Localized<string>`, activity text picks `ctx.space.locale`, and `uiMessages` supplies the type's web strings (served to the browser as `types.<id>.*`). Agent-facing text (tool descriptions, result data) stays locale-neutral; agents answer in their user's language. `get_space` reports the space's `locale`.

Adding a locale: extend `LOCALES` in `src/i18n/index.ts`; the type checker then points at every catalog missing it.

## Feeding tools

| Tool | Role | Purpose |
| --- | --- | --- |
| `log_feed` | member | breast left/right, bottle (breast milk/formula), solids; amount in ml or oz |
| `log_diaper` | member | wet / dirty / both, optional amount of each (small / normal / large) |
| `log_sleep` | member | start / end |
| `log_jaundice` | member | bilirubin reading in mg/dL or μmol/L, skin meter (TcB) or blood test (TSB) |
| `log_weight` | member | weight (g / kg / lb / oz), optional length and head circumference |
| `set_birth_info` | admin | birth date, time and weight (stored in space settings) |
| `import_events` | member | bulk-import up to 1000 past entries; duplicates skipped, atomic or per-row, `dryRun`; one undo reverts it |
| `update_event` | member (own) / admin (anyone's) | correct an entry |
| `delete_event` | member (own) / admin | soft delete |
| `undo_last` | member | revert the caller's latest change (a whole import counts as one); repeat to walk back |
| `list_events` | viewer | filtered, newest first |
| `summarize` | viewer | day or last N hours: totals, time since last feed/diaper, sleeping now, latest weight and change since birth weight, latest bilirubin with trend and age in hours |

Platform tools: `list_spaces`, `set_default_space` (root only), `get_space`, `get_activity`.

## Machine tools

A machine space holds computers its owner paired. Each computer runs the **connector** (`connector/`), which keeps a WebSocket open to that machine's Durable Object (`MachineDO`, Hibernation API, so an idle machine costs nothing). The Worker checks roles and records activity, then calls the DO, which relays the call to the connector. Commands run in a work container built from `connector/image`: read-only root, no capabilities, non-root, memory/CPU/pid limits, mounts only `~/AgentSpace/<name>` (as `/workspace`), the job files and a home volume. Nothing from the space runs on the host except the fixed power actions.

| Tool | Role | Purpose |
| --- | --- | --- |
| `status` | viewer | machines and whether they are online; for one machine, container state, host load and running jobs |
| `exec` | member | run a bash command; returns output and exit code if it ends within `wait` (default 30 s), else a `jobId` while it keeps running |
| `exec_output` | member | read a job's output from an offset, long-polling up to 20 s |
| `exec_kill` | member | stop a job |
| `power` | owner | reboot, shut down, sleep or lock the host (`confirm: true`) |

Jobs that went to the background notify the members when they end. At most 4 run at once per machine; output beyond 50 MB keeps its tail; finished jobs are kept 7 days.

**Pairing.** On the space page the owner adds a computer and gets a one-time code (10 minutes) and the command to run on it:

```sh
npx --yes github:LittleLittleCloud/agent-space#<tag> pair <CODE> --server https://agentspace.littlelittlecloud.com
```

The repository root is the connector package (`bin` → `connector/cli.js`; the Worker's packages are dev dependencies, so `npx` installs nothing). `pair` trades the code for a machine secret (`~/.agent-space/config.json`, mode 0600; the server keeps only its hash), builds the image and installs a per-user service (launchd, systemd user unit or a Windows scheduled task). It needs Docker and Node 24. `agent-space-connector uninstall` removes the service, container and pairing and keeps the shared folder. Connector tests: `npm run test:connector` (no Docker needed).

## Local development

Requires Node 24+.

```sh
npm install
cp .dev.vars.example .dev.vars        # fill in secrets
node scripts/generate-vapid.mjs       # VAPID keys for push; put both in .dev.vars
npm run db:migrate:local
npm run dev                           # http://localhost:8787
```

Sign-in is by a 6-digit code sent by email, typed on the login page. The email also links to `/login/code`, which signs in with one click in whatever browser opens it. A code, not a magic link, because agent apps often run the OAuth sign-in in an embedded browser that an email link can't reach. The link page never signs in on load, so link scanners and Safari's address-bar preload can't use the code up.

Outside production the login page also offers email + password, and sign-in emails (code and link) are printed to the console.

Connect an agent to `http://localhost:8787/mcp` (or a space's URL shown on its page). The consent page lets you grant all spaces or one.

```sh
npm run typecheck
npm test
```

## Deploying

There are two remote environments, defined under `env` in `wrangler.jsonc`:

| Environment | Worker | Deployed by CI when |
| --- | --- | --- |
| PR preview | Workers Preview `pr-<n>` of `agent-space-preview` | a pull request is opened or updated (deleted when it closes) |
| `preview` | `agent-space-preview` | a PR is merged into `main` |
| `production` | `agent-space` | a `v*` tag is pushed (`git tag v0.1.0 && git push --tags`) |

URLs: PR previews at `https://pr-<n>-agent-space-preview.g2260578356.workers.dev`, preview at `https://agent-space-preview.g2260578356.workers.dev`, production at `https://agentspace.littlelittlecloud.com` (the old `feed.littlelittlecloud.com` redirects there with 308, path and method preserved).

All changes go through pull requests; `main` only moves by merging one. Every PR runs CI (typecheck + tests), then creates a [Workers Preview](https://developers.cloudflare.com/workers/previews/) with `wrangler preview --env preview --name pr-<n>` and comments its URL on the PR. It runs alongside the deployed preview, never replacing it, and shares preview's D1, KV and queue (settings in `env.preview.previews`); it gets its own Durable Object namespace. A PR's pending migrations are applied to the preview database. Version URLs (`versions upload --preview-alias`) can't be used: Cloudflare doesn't generate them for Workers that define Durable Objects. Previews don't consume queues or run crons; the deployed preview Worker does both for messages they send. The `main` and tag jobs apply pending migrations, then run `wrangler deploy`.

### Releasing to production

1. In a PR, add an entry for the new version at the top of `src/releases.ts` (date, notes in English and Chinese). Merge it.
2. Tag `main` and push the tag: `git tag -a v0.2.1 -m "…" && git push origin v0.2.1`.

The production job refuses a tag that has no entry in `src/releases.ts`. The footer of every page shows the running version (`APP_VERSION`, injected at deploy: the tag in production, `main@<sha>` on preview, `pr-<n>@<sha>` on PR previews, `dev` locally) and links to `/releases`.

### One-time setup per environment (`<env>` = `preview` or `production`)

Resource names: preview uses `agent-space-preview` / `agent-space-notify-preview`; production uses `agent-space` / `agent-space-notify`.

1. Create the resources and paste the IDs into that environment's block in `wrangler.jsonc`:
   `wrangler d1 create <db>`, `wrangler kv namespace create OAUTH_KV --env <env>`, `wrangler queues create <queue>`.
2. In the same block set `APP_URL`, `EMAIL_FROM` and the `send_email` sender for your domain; set `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT`. Use a separate VAPID key pair and auth secrets per environment.
3. Set the Worker secrets: `wrangler secret put BETTER_AUTH_SECRET --env <env>`, likewise `CONSENT_SECRET` and `VAPID_PRIVATE_KEY`.
4. Preview only: PR Previews inherit no secrets. Put the same three on the Preview base config, which every Preview shares: `wrangler preview base-config secret put BETTER_AUTH_SECRET --env preview`, likewise `CONSENT_SECRET` and `VAPID_PRIVATE_KEY`.

### One-time setup in GitHub

1. Create a Cloudflare API token with *Workers Scripts: Edit*, *D1: Edit*, *Workers KV Storage: Edit*, *Queues: Edit* and *Account Settings: Read*.
2. Add it as the secret `CLOUDFLARE_API_TOKEN` in both GitHub environments (`preview`, `production`).
3. Set the repository variable `CLOUDFLARE_ACCOUNT_ID`. Deploy jobs are skipped until it exists.
4. Optional: add required reviewers to the `production` environment for a manual approval gate.

Manual deploy from a laptop: `wrangler d1 migrations apply DB --remote --env <env> && wrangler deploy --env <env>`.

## Not done yet

- Native push (APNs/FCM), SSE live refresh and MCP resource subscriptions are deliberately deferred.
- PNG app icons for iOS home screen (only an SVG icon ships today).
- Per-type migrations are generated into the single `drizzle/` folder.
