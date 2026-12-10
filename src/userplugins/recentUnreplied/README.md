# RecentUnreplied

Lists the recent DMs you haven't replied to, whether or not you've read them, so you can answer them without opening each one. It replaces the earlier RecentLeftUnread plugin, which only listed unread DMs.

- Open it with its speech-bubble button in the title bar. The badge is the number of conversations waiting.
- A conversation is listed when its newest message is from someone else. Replying, or the other person's message being followed by one of yours anywhere, takes it off the list.
- It checks your most recent DMs and group DMs (setting **conversations**, default 15). Bots are left out, and so are people hidden by TraceHide.
- Each conversation shows its last few messages (setting **contextMessages**, default 8). Unread ones are marked with a red bar.
- Type in the box under a conversation and press Enter to reply.
- **Dismiss** takes a conversation off the list without replying and marks it read. It comes back when they send something new. **Open** jumps to the DM.

## How it works

Whether you replied can only be told from a DM's messages. For DMs you have opened this session the client already has them. For the others, the first time you open the list the plugin asks Discord for each one's latest 25 messages, one DM at a time with a short pause, which is the same request the client makes when you click a DM. Until a DM is loaded it is listed only if it is unread.

The result of each check (the newest message of the DM and who wrote it) is remembered across restarts. A DM with nothing new since the last check is answered from that memory, so after the first time only DMs with new messages are loaded.

The last-check memory is kept in Discord's local database, not in the synced settings. Dismissed conversations are saved in the plugin setting `dismissed` (channel id → the message that was dismissed); see [PLUGIN_DATA.md](../../../PLUGIN_DATA.md).
