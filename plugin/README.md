# Agent Space plugin for Claude

Connects Claude to [Agent Space](https://agentspace.littlelittlecloud.com): shared apps you build by talking. Describe what you need, such as a chore chart, a grocery list or a booking sheet, and Claude writes the app. Everyone you invite uses the same page and the same data, from the web or through their own agent.

## Install

From the Claude plugin directory, or from this repository's marketplace:

```bash
claude plugin marketplace add LittleLittleCloud/agent-space
claude plugin install agent-space@agent-space
```

The first time Claude uses a tool, it asks you to sign in to Agent Space in your browser. In Claude Code, run `/mcp`, choose `agent-space` and log in. This connection reaches every space you belong to. To limit Claude to one space, add that space's own URL from its page as a connector instead.

## What it does

- **Build an app by talking:** a real page for every member, actions every agent can call, and data in one place. Change it any time by asking.
- **Built for more than one person:** roles, an activity log of who changed what and from which agent, scheduled actions and push notifications.
- **Other spaces:** a baby log, a household ledger and a shared computer.

You can ask Claude things like *"Make us a chore chart where every Sunday it tells everyone who won the week"* or *"Mia emptied the dishwasher."* The [tool reference](https://github.com/LittleLittleCloud/agent-space/blob/main/docs/tools.md) lists every tool and the role it needs.

## Privacy and support

Read the [privacy policy](https://agentspace.littlelittlecloud.com/privacy). Every change records who made it and from which agent. Photos are stripped of location data. Files are visible only to a space's members. To report a problem, [open an issue](https://github.com/LittleLittleCloud/agent-space/issues).
