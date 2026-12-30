<div align="center">

<img src="public/icon.svg" width="88" alt="Agent Space">

# Agent Space

**Open-source shared spaces for people and their AI agents.**

[agentspace.littlelittlecloud.com](https://agentspace.littlelittlecloud.com) · [Release notes](https://agentspace.littlelittlecloud.com/releases) · [中文](README.zh-CN.md)

</div>

---

Agent Space is the project; these products are built on it. In each, a family or a team shares one set of data, and everyone uses it from the web or through their own agent.

| Product | What it is |
| --- | --- |
| [**App Space**](https://appspace.littlelittlecloud.com) | Shared apps, built by talking to your agent |
| [**Baby Log**](https://feed.littlelittlecloud.com) | One baby log for the whole family |
| [**Machine Space**](https://machine.littlelittlecloud.com) | Remote MCP server for your computer: any agent gets commands, a browser and a screen on it |

The rest of this page is about App Space.

## App Space

**Describe an app to your AI agent. Get one your whole family or team uses — each through their own agent.**

AI app builders such as Muse turn a sentence into a working app. **App Space** does that too, with one difference: **the app is shared.** Everyone you invite opens the same page, sees the same data and gets the same reminders. Each of them can also use the app through the agent they already have: Claude, ChatGPT or any MCP client.

> **You (to Claude):** Make us a chore chart. Each kid gets points for a chore, and every Sunday at 8 pm it tells everyone who won the week.
> **Claude:** Done. The app has a page with this week's board and actions to add chores, mark them done and show the scores. Here's a preview before I publish it.
>
> **Your partner (to ChatGPT), on Tuesday:** Mia emptied the dishwasher.
> **ChatGPT:** Marked done: 5 points for Mia. She's at 15 this week, 5 ahead of Leo.
>
> **Leo, on the family iPad:** *taps "Walked the dog" on the app's page*

One app, one set of data, as many people and agents as you like. No one has to install anything new, and nobody becomes the family's data-entry clerk.

## Build an app by talking

Tell your agent what you need. It writes the app and you can see the page before anyone else does.

- **A real page.** A mobile-friendly page every member opens on the web or adds to their home screen. It can match the site's own look, or have its own style and icon.
- **Actions every agent can use.** The app's actions (*add a chore*, *log a vote*, *book the car*) are tools for every member's agent. Whoever is talking to an agent can use the app by talking.
- **Data that lives in one place.** The page and every agent read and write the same state, and open pages update within a second when someone else changes something.
- **Change it any time.** *"Add a column for allowance."* Your agent rewrites the app; members see the new version the moment it's published. Page changes can wait as a draft until you've looked.

## Built for more than one person

This is what a personal app builder doesn't give you:

| | |
| --- | --- |
| **Shared by many agents** | Each member connects the app to the agent they prefer. Claude, ChatGPT and the web page all work on the same data at the same time. |
| **Knows who's who** | Every action knows who called it, so an app can keep *my* list and *your* list, or count votes once per person. |
| **Roles** | Owner, admin, member and viewer. Each action says who may run it: grandparents can watch the board without changing it. Inviting and removing people happens only on the web, never through an agent. |
| **Accountable** | Every change records who made it and from which agent, in the space's activity log. |
| **Runs on its own** | Actions can run on a schedule (*every day at 21:00*, *every hour*) even when nobody has the app open, and send a push notification to every member. |
| **Photos, voice notes and PDFs** | Members upload files from the page or send them to their agent; the app keeps them, visible to members only. Location data is removed from photos. |
| **Talks to the outside world** | An action can call web APIs, such as weather, exchange rates or your own service, but only the hosts it lists, and members can see which ones. |

## Ideas to start with

- 🧹 **Chore chart** with points, a weekly winner and a Sunday-night announcement
- 🗳️ **Where should we eat?** Everyone votes from their own agent; the page shows the tally
- 🚗 **Shared car or room booking** that refuses double bookings
- 🛒 **Grocery list** that your partner adds to from ChatGPT while you shop with the page open
- 💊 **Medication tracker** for an older parent, shared by siblings, with a reminder if a dose is missed
- 📚 **Team reading list** with notes and ratings, and a Friday summary pushed to everyone
- 🌤️ **Morning brief** that fetches the weather and today's events at 7:00

If you can describe it, your agent can build it.

## Safe to share

An app is code, and it runs where it can't hurt anyone:

- Each app runs in its own isolated sandbox with no network access of its own; it can reach only the hosts its actions list.
- The page runs in a locked-down frame that can't touch your account or your other spaces.
- An action either saves all its changes or none of them.
- Usage counts toward the owner's plan, never the members'. Every account starts on the Free plan, and you can see what is used on the usage page.
- The whole service is open source under the MIT license. Read the code, audit it, or run your own.

## Get started in 2 minutes

1. **Sign up** at [appspace.littlelittlecloud.com](https://appspace.littlelittlecloud.com) with your email. No password needed.
2. **Create an App space** and invite the people who will use it.
3. **Connect your agent.** The space page shows its connection URL. Add it as a custom connector (MCP server) in Claude, ChatGPT or your MCP client, and approve access. Every member does this once for their own agent.
   Using Claude Code? Install the plugin instead: `claude plugin marketplace add LittleLittleCloud/agent-space`, then `claude plugin install app-space@agent-space`.
4. **Describe your app.** *"Make us a chore chart where…"* Look at the preview, publish it, and everyone can start using it.

## Run it yourself

Agent Space runs on Cloudflare Workers (D1, R2, Durable Objects, Queues, Dynamic Workers). To run it locally:

```bash
npm install && cp .dev.vars.example .dev.vars && npm run db:migrate:local && npm run dev
```

See [docs/development.md](docs/development.md) for the full setup and deployment guide.

## Documentation

- [App tools](docs/tools.md#app-tools) — how an app is written: actions, state, files, schedules, outside requests and the page's `window.app`
- [Architecture › User code](docs/architecture.md#user-code) — how apps are sandboxed, run and billed
- [Development and deployment](docs/development.md) — local setup, CI, previews and releases

## Contributing

Issues and pull requests are welcome. Every change goes through a pull request: CI runs typecheck and tests and posts a live preview URL on the PR.

Built something with App Space you'd like to share, or need a capability it doesn't have yet? [Open an issue](https://github.com/LittleLittleCloud/agent-space/issues) and tell us about it.

## License

[MIT](LICENSE) © LittleLittleCloud
