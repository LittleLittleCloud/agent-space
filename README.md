# Agent Space

A SaaS for agents. People create a **space**, invite their family or team, and connect the space's MCP endpoint to whatever agent they use (Claude, ChatGPT, any MCP client). Everyone then uses the space by talking to their own agent; all agents read and write the same records.

Space types: a **baby feeding log** (whoever feeds the baby or changes a diaper tells their agent, and everyone else's agent and the web app sees it) and a **household ledger** (snap a receipt to your agent and it is recorded, split by category, in double-entry books the family shares).

A third type, **shared computer** (`machine`), lets the owner pair a computer: the members' agents run commands on it, inside a hardened Docker container that sees one shared folder.

## Architecture

```
agents (Claude, ChatGPT, …)          browser
        │                               │
  /mcp (root)  /mcp/spaces/:id     web app + /api
        └──────────────┬────────────────┘
               platform layer  ── OAuth & connections · membership & roles ·
                               ── executor (minRole, idempotency, seq, activity) · Web Push
                               ── file storage (blobs: upload, read, references, cleanup)
                       │ ctx (space, actor, db)
               space type layer ── feeding · ledger · machine: schema + tools (machine also MachineDO)
                       │
         D1 (platform tables + type tables, all scoped by space_id) · R2 (files)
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
| Notifications | Web Push to the PWA (no native app). `activity` doubles as the outbox: a Queue dispatches it; a cron sweep re-enqueues anything not yet dispatched. The actor is never notified; per-space mute and quiet hours apply. An activity can carry a thumbnail and a page to open (`data.push`), e.g. new album photos. |
| Writes | Idempotent via `clientRequestId`; correctable with `update_event`, `delete_event` (soft) and `undo_last`. |
| Files | Platform blobs (`src/platform/blobs.ts`, design in #38). A type declares `blobs: { kinds }`; the web app uploads raw bytes to `POST /api/spaces/:id/blobs` (same-origin, type sniffed from the bytes) and gets a *staged* blob; a write tool's `plan()` calls `claimBlobs` + `attachBlobs` to use it, `releaseBlobs` / `restoreBlobs` on soft delete and undo. Images are re-encoded to WebP `thumb` (400px) and `display` (1600px) by the Images binding, with EXIF and GPS removed; originals are not kept. Audio and documents (PDF, ≤ 10 MB) are stored as uploaded (`orig`). Reads go through `GET /api/spaces/:id/blobs/:blobId/:variant`, which checks membership. The cron sweep deletes staged blobs after 24 h, released ones after 30 days, and a deleted space's files. 5 GB per space, 200 uploads per user per hour. Agents: a `blobInput({ kinds })` parameter takes a file inline as base64 (≤ 5 MB) and the executor stores it before `plan()`, which sees the blob id; a read tool returns `withImages(result, [{ blobId }])` to add up to 4 display-size image blocks to its MCP result. |

## Web app

Server-rendered pages (`src/ui.tsx`) with plain ES modules on top, no build step. Mobile first: a top bar and bottom tabs on phones, a sidebar from 960px. Design tokens (colours per entry kind, light and dark) and shared components live in `public/styles.css`; `public/lib.js` has the helpers (API, i18n, time, sheet, toast, confirm).

| Path | Rendered by |
| --- | --- |
| `/spaces`, `/spaces/new`, `/settings` | platform (`src/ui.tsx`, `public/app.js`) |
| `/spaces/:id` (home), `/spaces/:id/<view>` for each of the type's `webViews` | the type's module, `public/types/<type>.js` (`views.home`, `views.<view>`) |
| `/spaces/:id/activity`, `/spaces/:id/settings` (family & settings) | platform (`public/space.js`) |

A type module exports `setup(ctx)`, `views` and optionally `cardFacts(spaceId, timeZone)` (live facts on the spaces list) and `settingsSection(ctx)` → `{ html, wire(root) }` (its own rows on the family & settings page). It writes through the same tools agents use (`POST /api/spaces/:id/tools/:tool`).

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
| `log_bath` | member | bath time, optional duration in minutes |
| `log_height` | member | height (cm / in), optional head circumference |
| `log_outdoor` | member | time outdoors: start and duration in minutes |
| `set_birth_info` | admin | birth date, time and weight (stored in space settings) |
| `import_events` | member | bulk-import up to 1000 past entries; duplicates skipped, atomic or per-row, `dryRun`; one undo reverts it |
| `update_event` | member (own) / admin (anyone's) | correct an entry |
| `delete_event` | member (own) / admin | soft delete |
| `undo_last` | member | revert the caller's latest change (a whole import counts as one); repeat to walk back |
| `list_events` | viewer | filtered, newest first |
| `summarize` | viewer | day or last N hours: totals, minutes outdoors, time since last feed/diaper/bath, sleeping now, latest weight and change since birth weight, latest height, latest bilirubin with trend and age in hours, album photos added in the last 7 days |
| `get_milestones` | viewer | growth guide for the baby's age (or a given month): milestones, activities, notes, see-a-doctor warning signs, each with its sources |
| `set_display_settings` | admin | what the web app shows: `showOutdoorTime` (outdoor card and column on the trends page) |
| `set_guide_settings` | admin | turn the growth guide on or off; choose its sources (`nhc`, `cdc`, `aap`, `who`, `common`) |
| `get_agenda` | viewer | a day's growth to-dos (daily, weekly, this stage) and who did them; first times list their album photos, which count as done |
| `check_agenda_item` / `uncheck_agenda_item` | member (own) / admin | tick a to-do off (or back on); first-time items take `happenedOn` |
| `add_agenda_item` | member | the family's own to-do (text, date, optional time, repeat daily / weekly); shows from 3 days before, stays until checked off |
| `update_agenda_item` / `delete_agenda_item` | member (own) / admin | change or delete a family to-do |
| `add_photo` | member | one small photo inline as base64 (≤ 5 MB) into the family album, with caption, time and milestone |
| `add_photos` | member | up to 20 photos the caller uploaded in the web app, as one activity row |
| `list_photos` | viewer | album photos newest first (metadata, no images), by date range or milestone, paged |
| `get_photo` | viewer | up to 4 album photos as images (display size) plus their metadata |
| `get_upload_page` | member | link to the album upload page, for photos too large to pass inline |
| `update_photo` / `delete_photo` | member (own) / admin | change a photo's caption, time or milestone (`first_*` guide items); soft delete releases the file, `undo_last` restores it within 30 days |

### Growth guide and reminders

The guide's content (`src/spaces/feeding/guide/`) has been professionally reviewed. Every item names its sources; an item shows when at least one of its sources is enabled for the space. Babies born 3+ weeks before `dueDate` use corrected age.

Reminders are a platform capability: a type implements the optional `SpaceType.reminders(ctx, window)` and lists its `reminderKinds`. The 5-minute cron (`sweepReminders`) asks each space for reminders due since its last sweep and stores them in `reminder`, whose `(space_id, key)` primary key deduplicates; the queue delivers them to every member, skipping muted spaces, kinds a member turned off and quiet hours. Reminders write no activity. Feeding sends: `month` and `daily` (09:00), `nudge` (16:00), `checkup` (7 days ahead), `selfcheck`, `warning` (NHC warning signs), `weight`, `solids` and `safety` (12:00), each line tagged with its sources, and `custom` for family to-dos (20:00 the day before, and an hour before their time or 09:00 on the day).

## Ledger tools

Double-entry underneath (`src/spaces/ledger`, design in #57): `ledger_account` (a tree per type: asset, liability, income, expense, equity), `ledger_txn` and `ledger_line` (signed integer minor units, debit positive, plus the amount in the base currency; every transaction's base amounts sum to zero). Amounts in tool inputs are decimal strings. Errors carry `details.reason` (`unbalanced`, `items_mismatch`, `ambiguous_account`, `rate_required`, `duplicate_receipt`, …) so agents can fix the call. New spaces get a starter chart of accounts through `SpaceType.initSpaceData`.

| Tool | Role | Purpose |
| --- | --- | --- |
| `add_transaction` | member | expense / income / transfer shortcut (`amount`, `account`, `fundingAccount`), `items` for a receipt over several categories, or explicit `lines`; `receipt` attaches the photo inline; the member's default account when none is given |
| `update_transaction` / `delete_transaction` | member (own) / admin | correct any field (amount or account alone for a simple one, `items` to re-split); soft delete releases receipts |
| `undo_last` | member | revert the caller's latest change (transactions, accounts, attachments) |
| `list_transactions` / `get_transaction` | viewer | by day range, account subtree, kind, tag, words, total, recorder; paged |
| `list_accounts` / `get_balances` | viewer | chart with balances; net worth and period income / spending |
| `create_account` | member | account or category, optional opening balance |
| `update_account` | admin | rename, move, archive |
| `add_attachment` / `remove_attachment` | member (own) / admin | receipt photos or invoice PDFs on an existing transaction |
| `get_attachment` / `get_upload_page` | viewer / member | up to 4 receipt images; a link to upload large ones |
| `set_ledger_settings` | member (own default account) / admin | base currency (before the first transaction), daily summary, push threshold |
| `report` | viewer | spending and income by category with shares, 12-month trend, month-end net worth (the web charts' data) |
| `import_transactions` | member | up to 1000 rows (e.g. a WeChat Pay / Alipay / bank export); skips rows whose `importKey` was imported, or that match a hand-entered transaction (day, total, payee); `dryRun`; one undo reverts it. The web app imports WeChat Pay and Alipay CSV statements through it |
| `set_budget` / `get_budgets` | admin / viewer | monthly budget per expense category (sub-categories included); spent, left and % used |
| `add_recurring` / `update_recurring` / `list_recurring` / `record_recurring` | member (own) / admin; viewer | bills that come back (rent, subscriptions): a transaction template plus weekly / monthly / yearly due day; recording one moves it to the next due day; undoable |
| `assert_balance` / `list_assertions` | member / viewer | reconcile: record what an account really held at the end of a day and compare with the books; re-checked on every read |
| `export_ledger` | viewer | the books as CSV (one row per line) or a Beancount file, up to 5000 transactions |
| `merge_accounts` | admin | move every line, sub-account and default from one account into another of the same type, archive the first; undoable |

Reminders: `daily` at `dailySummaryTime` (21:00) with the day's spending, on days with entries; `bill` at 09:00 `remindDaysBefore` days before a recurring bill is due; `budget` when a category passes 80% and 100% of its monthly budget.

Platform tools: `list_spaces`, `set_default_space` (root only), `get_space`, `get_activity`.

## Machine tools

A machine space holds computers its owner paired. Each computer runs the **connector** (`connector/`, a C# Native AOT program), which keeps a WebSocket open to that machine's Durable Object (`MachineDO`, Hibernation API, so an idle machine costs nothing). The Worker checks roles and records activity, then calls the DO, which relays the call to the connector. Commands run in an execution backend chosen by the machine's `backend` setting; today the only one is `docker`, a work container built from `connector/image` (`ubuntu:24.04` with git, Python 3, Node LTS, ripgrep, jq and build tools; base image pinned by digest; machines with the GPU setting are started with `--gpus all`, so the container sees the host GPU driver): read-only root, no capabilities, non-root, memory/CPU/pid limits, mounts only `~/AgentSpace/<name>` (as `/workspace`), the job files and a home volume. Nothing from the space runs on the host except the fixed power actions.

| Tool | Role | Purpose |
| --- | --- | --- |
| `status` | viewer | machines and whether they are online; for one machine, container state, host load and running jobs |
| `exec` | member | run a bash command; returns output and exit code if it ends within `wait` (default 30 s), else a `jobId` while it keeps running |
| `exec_output` | member | read a job's output from an offset, long-polling up to 20 s |
| `exec_kill` | member | stop a job |
| `power` | owner | reboot, shut down, sleep or lock the host (`confirm: true`) |
| `diagnose` | member | checks Docker, the container (exec, network, GPU), shares, disk, the server connection and recent log lines, each with a hint; offline machines get what the server knows |

Jobs that went to the background notify the members when they end. At most 4 run at once per machine; output beyond 50 MB keeps its tail; finished jobs are kept 7 days.

**Getting the connector.** Each `v*` tag builds one binary per platform (`osx-arm64`, `osx-x64`, `linux-x64`, `linux-arm64`, `win-x64`, `win-arm64`; `.github/workflows/connector.yml`) and attaches it to that tag's GitHub release. The site serves them as `/connector/download/<target>` (a redirect to the release matching the deployed tag; previews use the latest release) and as one-line installers, `/connector/install.sh` and `/connector/install.ps1`, which download into `~/.agent-space/bin` and run the connector with the given arguments.

**Pairing** works from either side; both trade a one-time code (10 minutes) for a machine secret (`~/.agent-space/config.json`, mode 0600; the server keeps only its hash).

- From the web: the owner adds a computer on the space page and gets a command to run on it, e.g. `curl -fsSL https://agentspace.littlelittlecloud.com/connector/install.sh | sh -s -- pair <CODE> --server https://agentspace.littlelittlecloud.com` (PowerShell variant on the page).
- From the computer: `agent-space-connector pair --server <url>` (or the same installer without a code) asks `POST /machines/requests` for a code and shows it; the owner enters it under Add a computer (`POST /api/spaces/:id/machines/claim`); the connector polls and receives the secret once.

`pair` then builds the image and installs a per-user service that runs `~/.agent-space/bin/agent-space-connector run` (launchd, systemd user unit, or on Windows a login item in the user's Startup folder, no admin rights). It needs Docker. `install` reinstalls the service for an existing pairing, `restart` restarts it, `uninstall` removes the service, container and pairing and keeps the machine's folder. `doctor` runs the same checks as the `diagnose` tool, plus the service and connection; the running connector writes `~/.agent-space/state.json` for it. Run without arguments, `agent-space-connector` opens a terminal UI (RazorConsole, mouse supported): status, pairing, shared folders, doctor and the log. Computers that still run the old npx connector keep working; running the installer once switches them, keeping the pairing, image and container.

**Shared folders.** The owner can let the container see existing folders, chosen only on the computer itself: `share <folder> [--name <name>] [--write]` mounts it at `/shares/<name>`, read-only unless `--write`; `unshare <name>` and `shares` remove and list. Drives, the home folder (or a parent of it) and credential folders (`~/.ssh`, `~/.aws`, `~/.config`, `~/.docker`, `~/.agent-space`) are refused. The running connector notices the change, re-reports its shares and recreates the container once no job is running. Connector tests: `npm run test:connector` (`dotnet test`, .NET 10 SDK; no Docker needed). Design notes: issues #72 and #78.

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

Resource names: preview uses `agent-space-preview` / `agent-space-notify-preview` / `agent-space-blobs-preview`; production uses `agent-space` / `agent-space-notify` / `agent-space-blobs`.

1. Create the resources and paste the IDs into that environment's block in `wrangler.jsonc`:
   `wrangler d1 create <db>`, `wrangler kv namespace create OAUTH_KV --env <env>`, `wrangler queues create <queue>`, `wrangler r2 bucket create <bucket>` (R2 has no ID to paste; the Images binding needs no setup).
2. In the same block set `APP_URL`, `EMAIL_FROM` and the `send_email` sender for your domain; set `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT`. Use a separate VAPID key pair and auth secrets per environment.
3. Set the Worker secrets: `wrangler secret put BETTER_AUTH_SECRET --env <env>`, likewise `VAPID_PRIVATE_KEY`.
4. Preview only: PR Previews inherit no secrets. Put `BETTER_AUTH_SECRET` on the Preview base config, which every Preview shares: `wrangler preview base-config secret put BETTER_AUTH_SECRET --env preview` (any 32+ character value; sessions from the preview environment don't carry over). Push notifications are off in PR Previews: they get no `VAPID_PRIVATE_KEY`.

### One-time setup in GitHub

1. Create a Cloudflare API token with *Workers Scripts: Edit*, *D1: Edit*, *Workers KV Storage: Edit*, *Queues: Edit*, *Workers R2 Storage: Edit* and *Account Settings: Read*.
2. Add it as the secret `CLOUDFLARE_API_TOKEN` in both GitHub environments (`preview`, `production`).
3. Set the repository variable `CLOUDFLARE_ACCOUNT_ID`. Deploy jobs are skipped until it exists.
4. Optional: add required reviewers to the `production` environment for a manual approval gate.

Manual deploy from a laptop: `wrangler d1 migrations apply DB --remote --env <env> && wrangler deploy --env <env>`.

## Not done yet

- Native push (APNs/FCM), SSE live refresh and MCP resource subscriptions are deliberately deferred.
- PNG app icons for iOS home screen (only an SVG icon ships today).
- Per-type migrations are generated into the single `drizzle/` folder.
