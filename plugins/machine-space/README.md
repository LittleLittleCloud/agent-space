# Machine Space plugin for Claude

Connects Claude to [Machine Space](https://machine.littlelittlecloud.com), where you let your agents use computers you own. Pair a Mac, Linux or Windows computer, then ask Claude to run commands, builds and tests on it from anywhere. You can share a computer with people you trust, with a role for each.

## Setting up

In Claude Code, install it with `/plugin install machine-space --marketplace LittleLittleCloud/agent-space`.

1. Sign in at [machine.littlelittlecloud.com](https://machine.littlelittlecloud.com) and create a space.
2. On the computer you want to use, run the install command shown there. It installs `msc`, a small program that connects the computer to Machine Space, and shows a pairing code.
3. Add the computer to your space and enter the code.
4. The first time Claude uses Machine Space, it asks you to sign in to your Machine Space account in your browser.

This plugin installs nothing on a computer and pairs nothing by itself.

## Examples

- *"Run the tests on studio-mac and tell me what failed."*
- *"Start the build on my Linux box and let me know when it is done."*
- *"Which of my computers are online, and how much disk space is left?"*
- *"The desktop at home doesn't answer. What is wrong with it?"*

## Where commands run

The person at the computer chooses this with `msc`. Neither Claude nor the website can change it.

- **Container mode (needs Docker):** commands run in a Linux container. It sees one folder of the computer, plus folders the person chose to share. They can turn its network and GPU access off.
- **Host mode:** commands run directly on the computer, as its user. Running commands, using the screen and using the browser are each off until the person turns them on at that computer.

## What the tools can do

The plugin connects to one server, `https://machine.littlelittlecloud.com/mcp`. It works only on computers paired with spaces you belong to, and only within your role in each space.

**Read:** list your spaces (`list_spaces`), see a space, its members and your role (`get_space`), see who did what (`get_activity`), see computers and their state (`machine_status`), find out why one misbehaves (`machine_diagnose`), and read a running command's output (`machine_exec_output`).

**Run commands** (members, admins and the owner): `machine_exec` runs a shell command on the computer. A command can change or **delete** files it can reach, install software and use the network if that is on. `machine_exec_kill` stops a running command.

**Screen and browser** (admins and the owner only):
- `machine_computer` takes screenshots and uses the mouse and keyboard.
- `machine_browser` opens web pages, reads them, clicks, fills in fields and runs scripts in them.
- In container mode both act on a separate desktop and browser inside the container, with their own logins.
- In host mode they act on the **real screen and the owner's own browser, where the owner may be signed in to websites**. They work there only if the person at that computer turned them on. Claude is told to say what it is about to do and to ask before it sends, buys, deletes or signs in.

**Remote desktop:** `machine_desktop` returns a link where a signed-in member can watch the container's desktop. Admins and the owner can take over there, for example to sign in to a website themselves. While they do, Claude cannot use the mouse or keyboard.

**Power** (admins and the owner only): `machine_power` restarts, shuts down, sleeps or locks the computer, or restarts or stops the container in container mode. It requires confirmation from the user.

**Spaces:** `create_space` makes a new space that you own. `set_default_space` picks the one Claude uses when you don't name one. `call_space_tool` runs one of the tools above by name, for a space Claude has just created and whose tools it cannot see yet, with the same role checks. Inviting and removing people, changing roles and removing computers are done only on the website.

**No payments:** no tool moves money or changes your plan.

## What is sent and stored

Commands, their output, screenshots and page contents pass through the Machine Space server to Claude. The space's activity log records who ran each command and from which agent, and its members can see it. Members get a notification when a long command finishes. Read the [privacy policy](https://machine.littlelittlecloud.com/privacy).

## Help

If a computer is offline, wake it or run `msc doctor` on it. To disconnect one, remove it on the website or run `msc uninstall` on it. To report a problem, [open an issue](https://github.com/LittleLittleCloud/agent-space/issues) or write to support@littlelittlecloud.com.
