# App Space plugin for Claude

Connects Claude to [App Space](https://appspace.littlelittlecloud.com): shared apps you build by talking. Describe what you need, such as a chore chart, a grocery list or a booking sheet, and Claude writes the app. Everyone you invite uses the same page and the same data, from the web or through their own agent.

## Signing in

In Claude Code, install it with `/plugin install app-space --marketplace LittleLittleCloud/agent-space`.

The first time Claude uses App Space, it asks you to sign in to your App Space account in your browser.

## What it does

- **Build an app by talking:** a real page for every member, actions every agent can call, and data in one place. Change it any time by asking.
- **Built for more than one person:** roles, an activity log of who changed what and from which agent, scheduled actions and push notifications.

You can ask Claude things like *"Make us a chore chart where every Sunday it tells everyone who won the week"*, *"Mia emptied the dishwasher"* or *"What is still on the grocery list?"*

## What the tools can do

The plugin connects to one server, `https://appspace.littlelittlecloud.com/mcp`. It works only on your App Space account and the App spaces you belong to, and only within your role in each space. It does not use your browser, your other accounts or other websites.

**Read** (any member): list your spaces (`list_spaces`), see a space, its members and your role (`get_space`), see what changed and who changed it (`get_activity`), list an app's actions (`app_list_actions`), read its stored data (`app_get_state`), see its files (`app_get_file`), and read its code (`app_read_app_file`, owner only).

**Create and change:**
- `create_space` makes a new App space that you own. `set_default_space` picks which space Claude uses when you don't name one; it affects only you.
- `app_call_action` runs one of the app's own actions, which can add, change or **delete** the app's data, as the app's code defines. Each action has its own required role. An action either saves all its changes or none.
- `app_upload_file` stores a photo, voice note or PDF for the app. `app_set_icon` changes the app's icon (admins).

**Publish** (space owner only): `app_write_app_file` replaces the app's code (`actions.js`) or page (`index.html`) and makes it **live for every member** at once. A page change can wait as a draft that you preview; `app_publish_draft` then makes it live.

**Send:** an app's scheduled actions can send a **push notification to every member** of the space, at most one per run. An app's action can **send requests to outside web services**, but only to the host names that action lists (for example `api.weather.example`). Members can see those hosts in `app_list_actions`.

**Delete:** app actions can delete the app's own data and files, as described above. Deleted files can be restored for 30 days. Nothing here deletes a space, removes a member or changes anyone's access: inviting and removing people and changing roles are done only on the website.

**No payments:** nothing moves money. An app's usage counts toward its owner's App Space plan.

`call_space_tool` runs one of the App tools above by name, for a space Claude has just created and whose tools it cannot see yet. It reaches only your App spaces, with the same role checks, and runs nothing else.

**Limits on app code.** An app's code runs in an isolated sandbox on the server. It has no network access except `https` `GET` and `POST` requests to the hosts its action lists, up to 60 requests per call and 2 MB per response. It cannot use your browser, read your files or reach your other spaces. Its page runs in a locked-down frame that loads nothing from the network.

## Privacy and support

Read the [privacy policy](https://appspace.littlelittlecloud.com/privacy). Every change records who made it and from which agent. Photos are stripped of location data. Files are visible only to a space's members. To report a problem, [open an issue](https://github.com/LittleLittleCloud/agent-space/issues).
