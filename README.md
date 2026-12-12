<div align="center">

<img src="public/icon.svg" width="88" alt="Agent Space">

# Agent Space

**Shared spaces for the people you live and work with — used through the AI agent each of you already has.**

[**Get started → agentspace.littlelittlecloud.com**](https://agentspace.littlelittlecloud.com) · [Release notes](https://agentspace.littlelittlecloud.com/releases) · [中文](README.zh-CN.md)

</div>

---

Most AI agents are personal: what you tell yours, nobody else's knows. Agent Space gives a family or a team **one shared place** that every member's agent reads and writes.

Create a space, invite your people, and each of them connects it to the agent they already use — Claude, ChatGPT, or any MCP client. From then on you just talk:

> **You (to Claude):** Fed the baby 120 ml of formula just now.
> **Your partner (to ChatGPT), an hour later:** When did the baby last eat?
> **ChatGPT:** 120 ml of formula at 14:05, logged by your partner. That's 1 h 10 min ago.

No new app to learn, no one stuck being the family's data-entry clerk. Everyone uses the tool they like; the records stay in one place.

## What you can do with it

### 🍼 Baby log — for new parents and caregivers
Whoever feeds the baby, changes a diaper or puts them down for a nap tells their agent. Everyone sees it instantly.

- Feeds, diapers, sleep, weight, height, jaundice readings, baths and time outdoors
- *"How much did she eat today?"* — daily summaries and trends, time since the last feed
- A **growth guide** for the baby's age, with milestones, activities and warning signs, each citing its sources (WHO, CDC, AAP, China NHC); corrected age for preemies
- Daily to-dos and gentle reminders, plus your own family to-dos
- A shared **family album**: send a photo to your agent and tag the first smile
- Import past records from another app in one go

<p align="center">
<img src="docs/images/baby-home.jpg" width="240" alt="Baby log home: time since the last feed, sleep and diaper status, one-tap logging">&nbsp;&nbsp;<img src="docs/images/baby-trends.jpg" width="240" alt="Weight trend since birth">&nbsp;&nbsp;<img src="docs/images/baby-growth.jpg" width="240" alt="Growth guide to-dos with their sources">
</p>

### 💰 Household ledger — for families who share money
Snap a receipt to your agent; it reads the store, date, total and items, files one expense split by category, attaches the photo and repeats it back.

- Real double-entry books underneath: cash, cards, WeChat Pay, Alipay, credit cards — balances and net worth always add up
- Multiple currencies, monthly budgets per category, recurring bills with reminders
- Reports: spending by category, 12-month trend, net worth over time
- Import WeChat Pay, Alipay and bank statements; duplicates are caught
- Export to CSV or Beancount any time — your data is never locked in

<p align="center">
<img src="docs/images/ledger-home.jpg" width="240" alt="Ledger home: this month's spending, budgets and top categories">&nbsp;&nbsp;<img src="docs/images/ledger-reports.jpg" width="240" alt="Reports: spending by category, CSV and Beancount export">
</p>

### 🖥️ Shared computer — for teams and power users
Pair a computer once, and the members' agents can run commands on it — like SSH, but through the agents you already use.

- One-line setup, no ports to open: it connects out, so it works behind home and office routers
- Every command runs in a locked-down Linux container that sees only one folder; nothing touches the host
- Long jobs keep running in the background and notify everyone when they finish
- Optional GPU pass-through for ML work; every command is logged with who ran it and from which agent

## Why Agent Space

| | |
| --- | --- |
| **Bring your own agent** | Works with Claude, ChatGPT and any client that speaks [MCP](https://modelcontextprotocol.io). Each person keeps their favorite. |
| **One source of truth** | Every agent and the web app read and write the same records, in real time. |
| **Accountable** | Every change records who made it and from which agent. Mistakes are one *"undo that"* away. |
| **Roles and permissions** | Owner, admin, member and viewer — grandparents can follow along without editing; inviting and removing people is web-only, never something an agent can do. |
| **Notifications that respect you** | Push notifications to your phone, never for your own actions, with per-space mute and quiet hours. |
| **Works on any device** | A mobile-first web app you can add to your home screen, for when you'd rather tap than talk. |
| **Bilingual** | Full English and 简体中文, for the app and for each space. |
| **Private by design** | Photos are stripped of location data; files are only visible to the space's members. |
| **Open source** | The whole service is in this repository under the MIT license. Read the code, audit it, or run your own. |

## Get started in 2 minutes

1. **Sign up** at [agentspace.littlelittlecloud.com](https://agentspace.littlelittlecloud.com) with your email — no password needed.
2. **Create a space** — baby log, household ledger or shared computer — and invite your family or team.
3. **Connect your agent.** Each space page shows its connection URL. Add it as a custom connector (MCP server) in Claude, ChatGPT or your MCP client, and approve access.
4. **Start talking.** *"Log a wet diaper."* *"Here's the receipt from dinner."* *"Run the tests on the shared machine."*

Prefer a screen? Everything the agents can do is also in the web app.

## Run it yourself

Agent Space runs on Cloudflare Workers (D1, R2, Durable Objects, Queues). To run it locally:

```bash
npm install && cp .dev.vars.example .dev.vars && npm run db:migrate:local && npm run dev
```

See [docs/development.md](docs/development.md) for the full setup and deployment guide.

## Documentation

- [Agent tools](docs/tools.md) — every tool by space type, with the role it requires
- [Architecture](docs/architecture.md) — the platform layer, space type contract, web app and i18n
- [Development and deployment](docs/development.md) — local setup, CI, previews and releases

## Contributing

Issues and pull requests are welcome. Every change goes through a pull request: CI runs typecheck and tests and posts a live preview URL on the PR. New space types are a folder under `src/spaces/` plus one line in the registry — see [Architecture](docs/architecture.md).

**Running a business, clinic, school or community that wants its own space type?** [Open an issue](https://github.com/LittleLittleCloud/agent-space/issues) and tell us about it.

## License

[MIT](LICENSE) © LittleLittleCloud
