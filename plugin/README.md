# Agent Space plugin for Claude

Connects Claude to [Agent Space](https://agentspace.littlelittlecloud.com): shared spaces for families and teams that every member's agent reads and writes. A space can be a baby log, a household ledger or a shared computer.

## Install

From the Claude plugin directory, or from this repository's marketplace:

```bash
claude plugin marketplace add LittleLittleCloud/agent-space
claude plugin install agent-space@agent-space
```

The first time Claude uses a tool, it asks you to sign in to Agent Space in your browser. In Claude Code, run `/mcp`, choose `agent-space` and log in. This connection reaches every space you belong to. To limit Claude to one space, add that space's own URL from its page as a connector instead.

## What it does

- **Baby log:** feeds, diapers, sleep, growth, a growth guide, to-dos and a family album
- **Household ledger:** expenses from receipt photos, accounts, budgets, reports, statement import, CSV and Beancount export
- **Shared computer:** run commands on a paired machine inside a locked-down container

You can ask Claude things like *"Log 120 ml of formula"*, *"How much did we spend on groceries this month?"* or *"Run the tests on the shared machine."* The [tool reference](https://github.com/LittleLittleCloud/agent-space/blob/main/docs/tools.md) lists every tool and the role it needs.

## Privacy and support

Read the [privacy policy](https://agentspace.littlelittlecloud.com/privacy). Every change records who made it and from which agent. Photos are stripped of location data. Files are visible only to a space's members. To report a problem, [open an issue](https://github.com/LittleLittleCloud/agent-space/issues).
