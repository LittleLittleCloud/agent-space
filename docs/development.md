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

The same code runs as three sites, each a Worker with its own config, database, OAuth store, queue and accounts. `SPACE_TYPES` in each config picks the space types it serves:

| Site | Config | Serves | Production address |
| --- | --- | --- | --- |
| App Space | `wrangler.jsonc` | App spaces; the project's page on `PROJECT_URL` | `https://appspace.littlelittlecloud.com`, `https://agentspace.littlelittlecloud.com` |
| Baby log | `wrangler.feed.jsonc` | feeding | `https://feed.littlelittlecloud.com` |
| Shared computers | `wrangler.machine.jsonc` | machine (MachineDO, pairing, msc downloads) | `https://machine.littlelittlecloud.com` |

Each config has two remote environments under `env`:

| Environment | Worker | Deployed by CI when |
| --- | --- | --- |
| PR preview | Workers Preview `pr-<n>` of each site's preview Worker | a pull request is opened or updated (deleted when it closes) |
| `preview` | `agent-space-preview`, `agent-space-feed-preview`, `agent-space-machine-preview` | a PR is merged into `main` |
| `production` | `agent-space`, `agent-space-feed`, `agent-space-machine` | a `v*` tag is pushed (`git tag v0.1.0 && git push --tags`) |

The feed and machine sites deploy after App Space, and CI skips them while their config still has placeholder IDs (all zeros). Local dev and tests use `wrangler.jsonc`'s top level, which serves every type. To see the project's page locally, set `PROJECT_URL=http://127.0.0.1:8787` and open that address. To run one site locally as it is deployed, set `SPACE_TYPES` (and `ROOT_SPACE_TYPES`) in `.dev.vars`, e.g. `SPACE_TYPES=feeding`.

URLs: PR previews at `https://pr-<n>-agent-space[-feed|-machine]-preview.g2260578356.workers.dev` (one comment on the PR lists all three), previews at `https://agent-space[-feed|-machine]-preview.g2260578356.workers.dev`.

All changes go through pull requests; `main` only moves by merging one. Every PR runs CI (typecheck + tests), then creates a [Workers Preview](https://developers.cloudflare.com/workers/previews/) with `wrangler preview --env preview --name pr-<n>` and comments its URL on the PR. It runs alongside the deployed preview, never replacing it, and shares preview's D1, KV and queue (settings in `env.preview.previews`); it gets its own Durable Object namespace. A PR's pending migrations are applied to the preview database. Version URLs (`versions upload --preview-alias`) can't be used: Cloudflare doesn't generate them for Workers that define Durable Objects. Previews don't consume queues or run crons; the deployed preview Worker does both for messages they send. The `main` and tag jobs apply pending migrations, then run `wrangler deploy`, for each site.

### Releasing to production

1. In a PR, add an entry for the new version at the top of `src/releases.ts` (date, notes in English and Chinese). Merge it.
2. Tag `main` and push the tag: `git tag -a v0.2.1 -m "…" && git push origin v0.2.1`.

The production job refuses a tag that has no entry in `src/releases.ts`. The footer of every page shows the running version (`APP_VERSION`, injected at deploy: the tag in production, `main@<sha>` on preview, `pr-<n>@<sha>` on PR previews, `dev` locally) and links to `/releases`.

### Switching a site to the shared sign-in service

Every site's `preview` and production use it (`AUTH` and `AUTH_ISSUER` in the wrangler config); the PR previews and local development keep the built-in sign-in. Every MCP connection has to be authorized again after the switch, in either direction.

An account that signed up here under another id than the service has for the same email is refused until its id is rewritten:

```bash
node scripts/rewrite-user-id.mjs -c <the site's wrangler config> --env preview --from <id here> --to <id at the service>
```

That only counts rows; add `--apply` to write.

### Releasing msc

Machine Space's entry in the official [MCP Registry](https://registry.modelcontextprotocol.io) is `registry/machine-space/server.json`. Merging a change to it publishes it (`.github/workflows/mcp-registry.yml`, no secret needed); raise its `version` each time, which is independent of the site's tags.

msc has its own version, `msc/VERSION`, independent of the site's tags. Every change under `msc/` runs msc's tests (on Linux, plus the Windows-only ones on Windows) and builds all six binaries (`.github/workflows/msc.yml`); site CI (`ci.yml`) runs on Linux only and leaves msc out; a pull request that changes `msc/` without bumping `msc/VERSION` gets a notice. Once merged, a version that isn't published yet goes to the R2 bucket `agent-space-blobs`, in its own `msc/` folder (`msc/<version>/msc-<target>`, then `msc/latest.json`) and gets the git tag `msc-v<version>`. The machine site serves it right away in every environment: `/connector/download/<target>` streams it from the bucket and `/connector/latest` (what `msc update` asks) reports it. To re-upload a published version, run the workflow by hand on `main` with `force`.

### One-time setup per environment (`<env>` = `preview` or `production`)

Resource names: preview uses `agent-space-preview` / `agent-space-notify-preview` / `agent-space-blobs-preview`; production uses `agent-space` / `agent-space-notify` / `agent-space-blobs`.

1. Create the resources and paste the IDs into that environment's block in `wrangler.jsonc`:
   `wrangler d1 create <db>`, `wrangler kv namespace create OAUTH_KV --env <env>`, `wrangler queues create <queue>`, `wrangler r2 bucket create <bucket>` (R2 has no ID to paste; the Images binding needs no setup).
2. In the same block set `APP_URL`, `EMAIL_FROM` and the `send_email` sender for your domain; set `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT`. Use a separate VAPID key pair and auth secrets per environment.
3. Set the Worker secrets: `wrangler secret put BETTER_AUTH_SECRET --env <env>`, likewise `VAPID_PRIVATE_KEY`.
4. Preview only: PR Previews inherit no secrets. Put `BETTER_AUTH_SECRET` on the Preview base config, which every Preview shares: `wrangler preview base-config secret put BETTER_AUTH_SECRET --env preview` (any 32+ character value; sessions from the preview environment don't carry over). Push notifications are off in PR Previews: they get no `VAPID_PRIVATE_KEY`.

The feed and machine sites need their own D1, KV and queue per environment, the same way (`-c wrangler.feed.jsonc` / `-c wrangler.machine.jsonc` on every command): databases `agent-space-feed[-preview]` and `agent-space-machine[-preview]`, queues `agent-space-feed-notify[-preview]` and `agent-space-machine-notify[-preview]`. They use the existing R2 buckets, and each has its own VAPID key pair (public key in its config, `VAPID_PRIVATE_KEY` as a secret) and its own `BETTER_AUTH_SECRET`. Each needs `BETTER_AUTH_SECRET` on its Preview base config too, and its preview Worker deployed once (`wrangler deploy -c <config> --env preview`) before PR previews get a URL: a Worker that only exists because a secret was put on it has its workers.dev and preview URLs off. Production also needs the custom domains, which `wrangler deploy` attaches; `feed.littlelittlecloud.com` must first be detached from `agent-space` (the release that removes it from `wrangler.jsonc` does that).

### The 2026-12 split (one time)

Baby logs and shared computers used to live in App Space's database. To move them, after the release that stops serving them on agentspace.* has deployed (with the feed and machine sites deployed too, so their migrations are in place):

```bash
node scripts/split-sites.mjs --env production
```

It copies the data to the feed and machine databases, trims each copy to its type, records `space_moved` rows on agentspace.* (old links redirect) and deletes the moved spaces there. It refuses to run twice, and `--env local` tries it on local databases. People sign in again on the new sites, reconnect their agents and turn notifications on again (push subscriptions are not copied: each site has its own push key); computers pair again.

msc releases need no bucket of their own: the machine site's `MSC` binding, in every environment, points at the production `agent-space-blobs` bucket, and msc keeps everything under its `msc/` folder there.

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
