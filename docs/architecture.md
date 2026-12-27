# Architecture

How Agent Space is built: the platform layer every space type shares, the space type contract, the web app and localization. For the agent tools of each space type see [tools.md](tools.md); to run or deploy it see [development.md](development.md); for the machine space type (MachineDO, the connector msc and its backends) see [machine-architecture.md](machine-architecture.md).

## Architecture

![Components: the platform and the space types](images/architecture.svg)

- **Platform layer** (`src/platform`, `src/mcp`, `src/oauth.ts`, `src/push`) is shared by every space type: spaces, members, invitations, roles, agent connections, the MCP endpoints, the write executor, the activity log, push notifications and the code runner.
- **Sites:** the same code is deployed three times, each with its own D1, OAuth store, queue and accounts, and a `SPACE_TYPES` var that says which types it serves (`src/spaces/registry.ts`): `wrangler.jsonc` → appspace.littlelittlecloud.com (app), `wrangler.feed.jsonc` → feed.littlelittlecloud.com (feeding), `wrangler.machine.jsonc` → machine.littlelittlecloud.com (machine). `ROOT_SPACE_TYPES` says what each root `/mcp` serves. They share the R2 bucket (objects are keyed by space id). Each site's look follows from its types (`src/sites/index.ts`): feed.* keeps App Space's shell under its own name and front page (`src/sites/feed`); machine.* has its own terminal-style shell, front page and stylesheet (`src/sites/machine`, `public/machine/machine.css`), around the same pages. Local dev and tests serve every type; `npm run dev -- --var SPACE_TYPES:machine` (or the `machine-site` entry in `.claude/launch.json`) runs one site locally. Spaces moved off agentspace.* in the split are listed in `space_moved`, and their old pages, API and MCP addresses there redirect with 308 (`movedSpaceRedirect` in `src/index.tsx`).
- **Space types** (`src/spaces/<type>`) declare a settings schema, their own tables, and a list of tools with a `minRole`. Write tools return a *plan* (statements + result + activity); the platform executes it atomically with the seq increment, activity row and idempotency record. Adding a type = a folder plus one line in `src/spaces/registry.ts`, and for the web app a module `public/types/<type>.js` (see below).

### Key decisions

| Topic | Decision |
| --- | --- |
| Endpoints | Root `/mcp` covers every space of the site's root types the user belongs to (tools are prefixed `app_…`, `spaceId` optional). `/mcp/spaces/:id` is limited to one space (unprefixed tools). |
| Picking a space on root | explicit `spaceId` → the user's default for that type → the only space of that type → error `space_required` with candidates. |
| Identity | Agents act **as the user**: every connection is an OAuth grant bound to a user; all of a user's agents share that user's role. |
| Shared sign-in (previews and production) | With the `AUTH` binding, a separate sign-in service authorizes MCP clients: it shows the consent page, issues the tokens and checks them, and this app's own OAuth endpoints are off. It asks `ProductRpc` (`src/product-rpc.ts`, not reachable over HTTP) for the user's spaces and to create and activate connections. A space's own MCP address names itself as the OAuth resource, so the consent page preselects that space. The list of connections leaves out those whose grant is gone at that service. The web pages still sign people in here, by emailed code only, under the ids that service gives out. Without the binding nothing changes: the app does all of it itself. |
| Roles | `owner` > `admin` > `member` > `viewer`, re-checked on every call. Governance (invite, remove, roles, delete) is web-only, never an MCP tool. |
| Sync | The space is the single source of truth. Every write increments `space.seq` and writes an `activity` row; `get_activity(sinceSeq)` returns what changed. |
| Notifications | Web Push to the PWA (no native app). `activity` doubles as the outbox: a Queue dispatches it; a cron sweep re-enqueues anything not yet dispatched. The actor is never notified; per-space mute and quiet hours apply. An activity can carry a thumbnail and a page to open (`data.push`), e.g. new album photos. |
| Writes | Idempotent via `clientRequestId`; correctable with `update_event`, `delete_event` (soft) and `undo_last`. |
| Files | Platform blobs (`src/platform/blobs.ts`, design in [#38](https://github.com/LittleLittleCloud/agent-space/issues/38)). A type declares `blobs: { kinds }`; the web app uploads raw bytes to `POST /api/spaces/:id/blobs` (same-origin, type sniffed from the bytes) and gets a *staged* blob; a write tool's `plan()` calls `claimBlobs` + `attachBlobs` to use it, `releaseBlobs` / `restoreBlobs` on soft delete and undo. Images are re-encoded to WebP `thumb` (400px) and `display` (1600px) by the Images binding, with EXIF and GPS removed; originals are not kept. Audio and documents (PDF, ≤ 10 MB) are stored as uploaded (`orig`). Videos (MP4, MOV, WebM) are stored as uploaded too: up to 20 MB in one request, up to 500 MB in parts (`POST .../blobs/uploads` with the size, `PUT .../uploads/:blobId/parts/:n` of exactly 16 MB each but the last, `POST .../uploads/:blobId/complete`), because a Worker takes at most 100 MB per request and holds it in memory. The parts go to an R2 multipart upload; the announced size counts toward the quota from the start; once joined, the MP4 index (`moov`, read with ranged gets wherever it is) gives width, height (turned for upright phone videos), length and creation time, and a file without a video track is refused and deleted. An unfinished upload is a row without `ready_at`, which the sweep deletes. Reads go through `GET /api/spaces/:id/blobs/:blobId/:variant`, which checks membership, serves `Range` requests (206) for video players and `?download=1` as an attachment. The cron sweep deletes staged blobs after 24 h, released ones after 30 days, and a deleted space's files. 5 GB per space, 200 uploads per user per hour. Agents: a `blobInput({ kinds })` parameter takes a file inline as base64 (≤ 5 MB) and the executor stores it before `plan()`, which sees the blob id; a read tool returns `withImages(result, [{ blobId }])` to add up to 4 display-size image blocks to its MCP result. |

### User code

An `app` space runs JavaScript its owner wrote ([#77](https://github.com/LittleLittleCloud/agent-space/issues/77)). Two parts share the work:

| Part | Does |
| --- | --- |
| `src/platform/code-runner.ts` (platform) | The only place that loads a [Dynamic Worker](https://developers.cloudflare.com/dynamic-workers/): no network of its own, no bindings, 50 ms CPU and 10 s in all per call (20 s for an action with `hosts`). Reads the exported actions at publish, validates arguments, counts runs per space and day in `code_usage`. Stores neither code nor state. |
| `src/platform/outbound.ts` (platform) | `ctx.fetch`: makes the request for the code if it goes to a host the action declared (`hosts`). https only, every redirect checked, capped per call and per day, counted in `code_usage`. |
| `AppSpaceDO` (`src/spaces/app/do.ts`, one per space) | Keeps the code and the state in its own SQLite. Runs actions one at a time, checks each action's `minRole`, saves an action's writes in one transaction or not at all, enforces the daily limits on requests and changed values, and pauses runs while the owner's credit is used up (`ownerHasCredit`, rechecked every 5 minutes while there is credit). |

- **Order of a call:** `executeTool` → `call_action` → `AppSpaceDO` → code runner → Dynamic Worker. The activity row is written to D1 after the state is saved, so in the rare case that write fails the change has no activity line (the same as a machine command).
- **Network:** the Dynamic Worker has `globalOutbound: null`; only `ctx.fetch` gets out. Members see each action's hosts on the Actions tab, because an app can send those hosts whatever it stores. An action holds its space's queue while it waits for the network. A request already sent is not undone when the action fails.
- **Files:** an app uses the platform's blobs (kind of reference: `app.file`). Code and page only handle ids. The page is an opaque origin without cookies, so it cannot load `/api/.../blobs/...` itself: the surrounding page uploads and fetches for it and passes `Blob`s through `postMessage`, which is why `PAGE_CSP` needs no network source. It accepts only file ids, never addresses. References are in D1 and state is in the Durable Object, so there is no shared transaction: an action's files are attached before its state is saved (and taken back if that fails) and released after it. A crash in between leaves a file nothing mentions, never state naming a deleted file.
- **Icon:** `set_icon` attaches one image to the space itself (kind of reference: `space.icon`, `src/platform/icon.ts`) and releases the one before. The site shows its thumbnail in place of the type's badge; like any file, only members can load it.
- **Usage ledger (billing before payments):** `code_usage` holds runs, wall time and fetches per space and day; `usage_meter` (`src/platform/meter.ts`) holds the rest: `state_writes` and `state_bytes` from `AppSpaceDO` when an action changed state, `image_transforms` when an upload is processed, `machine_calls` when a command is relayed. The 5-minute cron (`rollupUsage`) writes each closed UTC day to `owner_usage`, per space owner and meter, with that day's storage (files plus app state) as byte-days; it stays when a space is deleted. `monthBill` adds the ledger for this month to today's live usage and prices it at the draft `PRICES`, every unit at full price (no monthly allowance), and pays all months so far from the user's credit: the sum of their `credit_grant` rows. Every account gets a `starter:<user id>` grant of `STARTER_CREDIT_USD` at sign-up (a better-auth `databaseHooks` hook); more is given per user with `npm run grant` (`scripts/grant-credit.mjs`, through `wrangler d1 execute`). Grants are only added, never changed: a negative grant takes credit back. Nothing is charged.
- **Schedules:** `write_app_file` copies each action's `schedule` to D1 (`app_schedule`). The 5-minute cron (`sweepSchedules`) only finds what is due and queues it; the queue consumer (`runSchedule`) has `AppSpaceDO` run the action, after the batch's pushes and side by side with other apps. The Durable Object checks the live code still has that schedule and keeps the outcome per planned time, so a message delivered twice runs once. `code_usage.scheduled_runs` counts these runs. PR previews have no cron, and their app spaces live in their own Durable Object namespace, so schedules do not run there.
- **Cost:** a Dynamic Worker is billed per unique id and code per day, not per call, so always load it with a stable id. The id contains the space id: an isolate keeps module globals between calls, and two spaces with the same code must not share one. Needs Workers Paid.
- **CPU limit:** enforced by Cloudflare only. `wrangler dev` and the tests do not stop a busy loop.
- **The app's page:** `index.html` is untrusted too, and runs in the member's browser, so it never becomes a document of this site. `GET /api/spaces/:id/app/page` returns it as JSON, and `public/types/app.js` shows it through `srcdoc` in an iframe with `sandbox="allow-scripts allow-forms"`. Never add `allow-same-origin`: the page could then act as the member in all their spaces.
  - Its first element is a policy that blocks all network access (`PAGE_CSP` in `src/spaces/app/routes.ts`), and the space page's `frame-src 'none'` stops it from navigating away.
  - It reaches the app only through `window.app`: messages to the surrounding page, which calls `call_action` and `get_state` of this one space as the signed-in member.
  - **Live changes:** while its tab is visible, the surrounding page holds a WebSocket to `AppSpaceDO` (`GET /api/spaces/:id/app/live`; session, membership and `Origin` checked). After an action's state is saved the object sends `{ stateSeq }` to every socket, never the state, and the page's `app.onChange` listeners run. It uses the Hibernation API, so waiting pages cost nothing: no timers in the object. Removing a member closes their sockets (`onMemberRemoved`). The 30-second refresh stays as the fallback.
  - A page that contains `<meta name="app-style" content="platform">` gets `public/styles.css` and `public/app-page.css` inlined ahead of it (`src/spaces/app/page-style.ts`), so it looks like the rest of the site. Published apps depend on the classes and variables the agent guide names; do not rename them.
  - A page can wait as a draft (`write_app_file` with `draft: true`, kept in `AppSpaceDO`). The owner opens it at `/spaces/:id?draft`, in the same sandbox, and publishes it there or through `publish_draft`. It runs against the live actions and the real state. Publishing any page removes the draft.
  - Known gap: browsers have no working switch for WebRTC, so a page written to leak could still send out what its viewer can read in the app.
- **Deleting a space:** `deleteSpaceData` covers D1 only. A type that keeps data elsewhere adds `purgeSpaceData`, which runs from the queue after the delete and is retried by the cron sweep (`src/platform/purge.ts`).

## Web app

Server-rendered pages (`src/ui.tsx`) with plain ES modules on top, no build step. Mobile first: a top bar and bottom tabs on phones, a sidebar from 960px. Design tokens (colours per entry kind, light and dark) and shared components live in `public/styles.css`; `public/lib.js` has the helpers (API, i18n, time, sheet, toast, confirm).

| Path | Rendered by |
| --- | --- |
| `/spaces`, `/spaces/new`, `/settings` | platform (`src/ui.tsx`, `public/app.js`) |
| `/usage` | platform, server only (`src/platform/usage.ts`): code runs, outside requests, activity entries and file storage of the spaces the user belongs to; above them, this month's bill for the spaces the user owns (`src/platform/billing.ts`); `?space=<id>` narrows it to one space |
| `/spaces/:id` (home), `/spaces/:id/<view>` for each of the type's `webViews` | the type's module, `public/types/<type>.js` (`views.home`, `views.<view>`) |
| `/spaces/:id/activity`, `/spaces/:id/settings` (members & settings) | platform (`public/space.js`) |

A type module exports `setup(ctx)`, `views` and optionally `cardFacts(spaceId, timeZone)` (live facts on the spaces list) and `settingsSection(ctx)` → `{ html, wire(root) }` (its own rows on the members & settings page). It writes through the same tools agents use (`POST /api/spaces/:id/tools/:tool`).

## Languages (i18n)

Two locales, `zh-CN` and `en`, at two levels (`src/i18n`):

| Level | Decided by | Covers |
| --- | --- | --- |
| Viewer (app layer) | `locale` cookie (the 中文 / English switch in the sidebar and account menu), else `Accept-Language`, else English | web pages, the OAuth consent page, sign-in emails, browser strings |
| Space (space layer) | `space.locale`, chosen at creation (defaults to the creator's language), changeable by admins | activity lines, push notifications, invitation emails |

Space types localize through the contract: `displayName` and `description` are `Localized<string>`, activity text picks `ctx.space.locale`, and `uiMessages` supplies the type's web strings (served to the browser as `types.<id>.*`). Agent-facing text (tool descriptions, result data) stays locale-neutral; agents answer in their user's language. `get_space` reports the space's `locale`.

App Space's Worker also answers agentspace.littlelittlecloud.com (`PROJECT_URL`), its old address: the introduction page of the project (`src/sites/project.tsx`), `/releases` and `/privacy`. It redirects every other path there to the same path on appspace.*, or to the site a moved space went to.

Public pages (`PUBLIC_PATHS` in `src/seo.tsx`: the home page, use cases, release notes, privacy) have one address per language, so search engines can index both: English at the plain path (`/privacy`), Chinese under `/zh` (`/zh/privacy`). The plain path sends viewers whose language is Chinese on to `/zh`. These pages get a canonical URL, `hreflang` links, `og:` tags and a place in `/sitemap.xml`; give a new one a `path` on its `Layout`, a `publicPage` route and an entry in `PUBLIC_PATHS`. Every other page, and every page of a deployment that isn't production, is `noindex`. The link-preview images come from `scripts/og-images.mjs`.

Adding a locale: extend `LOCALES` in `src/i18n/index.ts`; the type checker then points at every catalog missing it.

