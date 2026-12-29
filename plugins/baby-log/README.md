# Baby Log plugin for Claude

Connects Claude to [Baby Log](https://feed.littlelittlecloud.com), a shared log for a baby's feeds, diapers, sleep, growth and photos. Tell Claude what happened and it writes it down. Everyone you invite sees the same log, on the web or through their own agent.

## Signing in

In Claude Code, install it with `/plugin install baby-log --marketplace LittleLittleCloud/agent-space`.

The first time Claude uses Baby Log, it asks you to sign in to your Baby Log account in your browser.

## Examples

- *"She had 90 ml at 3:15."*
- *"Wet diaper just now, and she fell asleep ten minutes ago."*
- *"How much did she eat today, and when was the last feed?"*
- *"She weighed 4.2 kg at the check-up. How much is that since birth?"*
- *"Show me this week's photos."*

## What the tools can do

The plugin connects to one server, `https://feed.littlelittlecloud.com/mcp`. It works only on the baby logs you belong to, and only within your role in each. It does not use your browser, your other accounts or other websites.

**Read:** list your logs (`list_spaces`), see a log, its members and your role (`get_space`), see who changed what (`get_activity`), list entries (`feeding_list_events`), get totals and the latest measurements (`feeding_summarize`), list and look at photos (`feeding_list_photos`, `feeding_get_photo`), and get a link to the page where you upload them (`feeding_get_upload_page`).

**Add entries:** feeds, diapers, sleep, baths, time outdoors, weight, height, head circumference and jaundice readings (the `feeding_log_…` tools). `feeding_import_events` adds many past entries at once and skips ones that are already there.

**Correct and delete:** `feeding_update_event` changes an entry and `feeding_delete_event` deletes one. You can change your own entries; changing someone else's needs an admin. `feeding_undo_last` takes back your own last change.

**Photos and videos:** `feeding_add_photo`, `feeding_add_photos` and `feeding_add_video` add to the album, `feeding_update_photo` and `feeding_set_video_poster` edit it, and `feeding_delete_photo` removes something from it. Removed items can be restored for 30 days.

**Settings** (admins and the owner only): the baby's birth details (`feeding_set_birth_info`) and what the web app shows (`feeding_set_display_settings`).

**Logs:** `create_space` makes a new log that you own. `set_default_space` picks the one Claude uses when you don't name one. `call_space_tool` runs one of the tools above by name, for a log Claude has just created and whose tools it cannot see yet, with the same role checks. Inviting and removing people and changing roles are done only on the website.

**No payments:** no tool moves money or changes your plan.

## Not medical advice

Baby Log records what you enter and adds it up. It does not judge whether a value is safe. Ask your doctor about anything that worries you.

## Privacy and support

A log is visible only to the people invited to it, and every change records who made it and from which agent. Photos are stripped of location data. Read the [privacy policy](https://feed.littlelittlecloud.com/privacy). To report a problem, [open an issue](https://github.com/LittleLittleCloud/agent-space/issues) or write to support@littlelittlecloud.com.
