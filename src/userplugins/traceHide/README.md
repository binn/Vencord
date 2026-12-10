# TraceHide

Hide chosen people from your Discord, for screensharing and peace of mind. While hiding is on, a
hidden person:

- has no DM in your DM list and no unread-DM bubble in the server list
- doesn't appear in any friends-list tab or its counts
- triggers no notification popup or sound
- can't ring you (no ringtone, popup or taskbar flash)
- doesn't add to the red badge on the app icon, tray or Home button

Nothing changes on Discord's side. Their messages still arrive and stay unread, and calls still happen. Turn hiding off and everything is back as it was.

## Use
- **Hide someone:** right-click them anywhere and tick **TraceHide**. Untick it to unhide, or use
  **Unhide** in the plugin settings.
- **Toolbar button** (top right, an eye): the badge counts unread messages from hidden people.
  Click it for the popout: your hidden people (click one to open their DM) and the **inbox** of
  their DMs and mentions of you. Right-click the button, or use the switch in the popout, to turn
  hiding on or off.
- **Auto mode** (setting): hiding turns on the moment you click Go Live and off when the stream
  ends. If it was already on, it stays on.
- **While screensharing:** the inbox is blurred until you click **Show anyway**, and the toolbar
  badge shows a dot instead of a number (both optional).
- **Panic button:** while Settings is open, a red **Panic** button sits in the bottom-left corner
  on every page. After two confirmations it closes the DM of everyone on your list. This is the
  same as the × on a DM: messages aren't deleted, and the DM comes back if either of you writes.

## Settings
| setting | default |
|---|---|
| Hidden users | list with Unhide buttons |
| Auto mode on screenshare | off |
| Blur inbox while screensharing | on |
| Dot instead of count while screensharing | on |
| Inbox size | 100 messages (kept across restarts) |
| Show Panic button in Settings | on |

## How it hooks in
All patches target Discord's own stores. See the header comment in `index.tsx` for the full list.
Calls are handled by a Flux interceptor that removes you from the call's ring list.

## Added later

- **Servers:** right-click a server and pick **TraceHide** to hide it. While hiding is on it disappears from the server list (via CSS on the server icon's id), its notifications are silenced, its mentions come off the badge count, and mentions of you there go to the inbox. A folder's badge can still count a hidden server, and it still shows in the quick switcher and mutual-server lists.
- **PinDMs:** hidden people's DMs are also dropped from the PinDMs plugin's pinned categories, by wrapping three of that plugin's methods (`pinDms.ts`).
- **DmHistory:** closed DMs of hidden people are not shown by the DmHistory plugin.
