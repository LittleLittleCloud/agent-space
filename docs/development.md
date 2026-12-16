# Development and deployment

## Local development

Requires Node 24+. The machine connector msc (`msc/`) also needs the .NET 11 SDK: `npm run test:msc` runs its tests, and `dotnet run --project msc/src/AgentSpace.Msc` runs it (no arguments opens its terminal UI).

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

### Releasing msc

msc has its own version, `msc/VERSION`, independent of the site's tags. Every change under `msc/` builds the Linux and Windows binaries (`.github/workflows/msc.yml`); the macOS ones, whose runners are scarce, build only for a release: when a pull request bumps `msc/VERSION` and when that version is published; a pull request that changes `msc/` without bumping `msc/VERSION` gets a notice. Once merged, a version that isn't published yet goes to the R2 bucket `agent-space-blobs`, in its own `msc/` folder (`msc/<version>/msc-<target>`, then `msc/latest.json`) and gets the git tag `msc-v<version>`. Every environment serves it right away: `/connector/download/<target>` streams it from the bucket and `/connector/latest` (what `msc update` asks) reports it. To re-upload a published version, run the workflow by hand on `main` with `force`.

### One-time setup per environment (`<env>` = `preview` or `production`)

Resource names: preview uses `agent-space-preview` / `agent-space-notify-preview` / `agent-space-blobs-preview`; production uses `agent-space` / `agent-space-notify` / `agent-space-blobs`.

1. Create the resources and paste the IDs into that environment's block in `wrangler.jsonc`:
   `wrangler d1 create <db>`, `wrangler kv namespace create OAUTH_KV --env <env>`, `wrangler queues create <queue>`, `wrangler r2 bucket create <bucket>` (R2 has no ID to paste; the Images binding needs no setup).
2. In the same block set `APP_URL`, `EMAIL_FROM` and the `send_email` sender for your domain; set `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT`. Use a separate VAPID key pair and auth secrets per environment.
3. Set the Worker secrets: `wrangler secret put BETTER_AUTH_SECRET --env <env>`, likewise `VAPID_PRIVATE_KEY`.
4. Preview only: PR Previews inherit no secrets. Put `BETTER_AUTH_SECRET` on the Preview base config, which every Preview shares: `wrangler preview base-config secret put BETTER_AUTH_SECRET --env preview` (any 32+ character value; sessions from the preview environment don't carry over). Push notifications are off in PR Previews: they get no `VAPID_PRIVATE_KEY`.

msc releases need no bucket of their own: every remote environment's `MSC` binding points at the production `agent-space-blobs` bucket, and msc keeps everything under its `msc/` folder there.

### One-time setup in GitHub

1. Create a Cloudflare API token with *Workers Scripts: Edit*, *D1: Edit*, *Workers KV Storage: Edit*, *Queues: Edit*, *Workers R2 Storage: Edit* and *Account Settings: Read*.
2. Add it as the secret `CLOUDFLARE_API_TOKEN` in both GitHub environments (`preview`, `production`). msc publishing (`msc.yml`) uses the `preview` one, so the `preview` environment must allow the `main` branch.
3. Set the repository variable `CLOUDFLARE_ACCOUNT_ID`. Deploy jobs are skipped until it exists.
4. Optional: add required reviewers to the `production` environment for a manual approval gate.

Manual deploy from a laptop: `wrangler d1 migrations apply DB --remote --env <env> && wrangler deploy --env <env>`.

## Not done yet

- Native push (APNs/FCM), SSE live refresh and MCP resource subscriptions are deliberately deferred.
- PNG app icons for iOS home screen (only an SVG icon ships today).
- Per-type migrations are generated into the single `drizzle/` folder.
