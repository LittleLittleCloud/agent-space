# Agent Space

A SaaS for agents. People create a **space**, invite their family or team, and connect the space's MCP endpoint to whatever agent they use (Claude, ChatGPT, any MCP client). Everyone then uses the space by talking to their own agent; all agents read and write the same records.

The first space type is a **baby feeding log**: whoever feeds the baby or changes a diaper tells their agent, and everyone else's agent (and the web app) sees it.

## Architecture

```
agents (Claude, ChatGPT, …)          browser
        │                               │
  /mcp (root)  /mcp/spaces/:id     web app + /api
        └──────────────┬────────────────┘
               platform layer  ── OAuth & connections · membership & roles ·
                               ── executor (minRole, idempotency, seq, activity) · Web Push
                       │ ctx (space, actor, db)
               space type layer ── feeding: schema + 8 tools
                       │
                   D1 (platform tables + type tables, all scoped by space_id)
```

- **Platform layer** (`src/platform`, `src/mcp`, `src/oauth.ts`, `src/push`) is shared by every space type: spaces, members, invitations, roles, agent connections, the MCP endpoints, the write executor, the activity log and push notifications.
- **Space types** (`src/spaces/<type>`) declare a settings schema, their own tables, and a list of tools with a `minRole`. Write tools return a *plan* (statements + result + activity); the platform executes it atomically with the seq increment, activity row and idempotency record. Adding a type = a folder plus one line in `src/spaces/registry.ts`.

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

## Feeding tools

| Tool | Role | Purpose |
| --- | --- | --- |
| `log_feed` | member | breast left/right, bottle (breast milk/formula), solids; amount in ml or oz |
| `log_diaper` | member | wet / dirty / both |
| `log_sleep` | member | start / end |
| `update_event` | member (own) / admin (anyone's) | correct an entry |
| `delete_event` | member (own) / admin | soft delete |
| `undo_last` | member | revert the caller's latest change; repeat to walk back |
| `list_events` | viewer | filtered, newest first |
| `summarize` | viewer | day or last N hours: totals, time since last feed/diaper, sleeping now |

Platform tools: `list_spaces`, `set_default_space` (root only), `get_space`, `get_activity`.

## Local development

Requires Node 24+.

```sh
npm install
cp .dev.vars.example .dev.vars        # fill in secrets
node scripts/generate-vapid.mjs       # VAPID keys for push; put both in .dev.vars
npm run db:migrate:local
npm run dev                           # http://localhost:8787
```

Outside production the login page also offers email + password, and magic-link emails are printed to the console.

Connect an agent to `http://localhost:8787/mcp` (or a space's URL shown on its page). The consent page lets you grant all spaces or one.

```sh
npm run typecheck
npm test
```

## Deploying

1. `wrangler d1 create agent-space`, `wrangler kv namespace create OAUTH_KV`, `wrangler queues create agent-space-notify`; put the IDs in `wrangler.jsonc`.
2. Set `APP_URL`, `EMAIL_FROM` and the `send_email` sender for your domain; set `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT`.
3. `wrangler secret put BETTER_AUTH_SECRET`, `CONSENT_SECRET`, `VAPID_PRIVATE_KEY`.
4. `npm run db:migrate:remote && npm run deploy`.

## Not done yet

- Native push (APNs/FCM), SSE live refresh and MCP resource subscriptions are deliberately deferred.
- PNG app icons for iOS home screen (only an SVG icon ships today).
- Per-type migrations are generated into the single `drizzle/` folder.
