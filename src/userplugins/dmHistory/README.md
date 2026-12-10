# DmHistory

Remembers every DM you have had open and keeps the closed ones in your DM list.

- Closed DMs sit at the bottom of the list, greyed out with a box icon, sorted by name.
- Click one to open the DM again. Right-click to remove it from the history.
- It only knows DMs that were open while the plugin was running.
- People hidden by TraceHide stay hidden.

## How it works

On connect and whenever a DM opens, the plugin saves the channel id, the other person's id, their name and a small avatar URL. Two patches in the DM list add the closed channel ids after the open ones and draw a row for them. The row is drawn from the saved name and avatar, so no requests are made for closed DMs until you click one.

Data is in the plugin setting `dms`; see [PLUGIN_DATA.md](../../../PLUGIN_DATA.md). With cloud sync on, those names and avatars are uploaded with your settings.
