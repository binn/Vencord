# Where the userplugins keep their data

Everything lives in two places. Back up the first one and you have nearly all of it.

| Place | What | Backed up by |
|---|---|---|
| `%APPDATA%\Vencord\` | Settings file and ClientGateway's event log | Copying the folder |
| Discord's IndexedDB (Vencord `DataStore`) | TraceHide's secret inbox and RecentUnreplied's last-check cache | Nothing. It stays on this PC |

To move to another PC: copy `%APPDATA%\Vencord\` there, or turn on Vencord cloud sync for the settings part.

## Settings: `%APPDATA%\Vencord\settings\settings.json`

One JSON file. Each plugin has an object under `plugins.<PluginName>`. Vencord cloud sync (Vencord settings → Cloud) uploads this whole file, and Vencord's own "Backup & Restore" exports it. Nothing else is synced.

Because the whole file syncs, these values go to the Vencord cloud when sync is on: the names and avatars of people you have DMed (DmHistory), the MaxCalls webhook URL, and any API keys other plugins keep in their settings.

| Plugin | Key | Shape | Meaning |
|---|---|---|---|
| DmHistory | `dms` | `{ [channelId]: { userId, name, avatar } }` | Every DM ever seen open. `avatar` is a 32px image URL, `name` the display name when last seen |
| PinFriendsList | `categories` | `[{ id, name, userIds: string[] }]` | Pinned friends by category, each in the order they were pinned. `pinnedIds` is the older flat list and is emptied on migration |
| PinDMs | `userBasedCategoryList` | `{ [yourUserId]: [{ id, name, color, channels: string[], collapsed? }] }` | Pin categories per account. `channels` are DM channel ids |
| PinDMs | `closedDmRecipients` | `{ [channelId]: userId }` | Who a closed pinned DM was with, so it can be reopened from the plugin's settings |
| TraceHide | `hiddenUsers` | `string[]` of user ids | People to hide |
| TraceHide | `hiddenGuilds` | `string[]` of server ids | Servers to hide |
| TraceHide | `active` | `boolean` | Whether hiding is on |
| RecentUnreplied | `dismissed` | `{ [channelId]: messageId }` | Conversations taken off the list without a reply, until a newer message arrives |
| MaxCalls | `watchedChannels` | `string[]` of voice channel ids | Voice channels that notify on joins |
| MaxCalls | `webhookUrl` | `string` | Discord webhook used for phone notifications |
| ClientGateway | `cacheEvents` | `boolean` | Whether the event log and message index are written |
| ClientGateway | `cacheIgnoredTypes` | comma-separated `string` | Event types that are not logged |

FakeBlock, YoutubeMusic and Snappy save nothing. CallRecorder keeps two settings here: `reminderMinutes` (number) and `stopWhenRunning` (program name).

## TraceHide inbox: IndexedDB key `TraceHide_inbox`

An array, newest first, capped by the `inboxSize` setting:

```json
{ "id": "message id", "channelId": "…", "guildId": "… or null", "authorId": "…",
  "content": "first 300 characters", "timestamp": "ISO 8601", "read": false }
```

It is deliberately not in the settings file, so message text never reaches the cloud.

## RecentUnreplied cache: IndexedDB key `RecentUnreplied_checked`

`{ [channelId]: { id, authorId, bot } }`: the newest message of each DM and who wrote it, as of the last check. A DM whose newest message id still matches is not asked about again. It is derived data: deleting it only means the recent DMs are loaded once more.

## ClientGateway event log: `%APPDATA%\Vencord\CacheEverything\`

Written by ClientGateway's local cache. This used to be the separate CacheEverything plugin; the folder name is unchanged.

### Files

`events-<YYYY-MM-DD-HH>-<start ms>.ndjson.zst`

- One file per UTC hour and per Discord start. `<start ms>` is the Unix time the file was opened.
- Names sort in time order. Replaying is reading the files in name order.
- Each file is a single zstd stream (`.gz` and gzip instead, if Discord's runtime has no zstd).
- The file Discord is currently writing has no end marker yet. Readers must accept an "unexpected end" error there; everything before it is valid. The same is true of the last file after a crash.

### Lines

Newline-delimited JSON, one event per line:

```json
{"t": 1796709600123, "a": {"type": "MESSAGE_CREATE", "channelId": "…", "message": { … }}}
```

- `t`: Unix time in milliseconds when the client dispatched the event.
- `a`: the Flux action exactly as Discord's client dispatched it. `a.type` is always present. The other fields depend on the type and are Discord's own, so they can change with Discord updates.
- Changes made while writing: string values under keys containing `token`, `password`, `secret` or `ticket` become `"[redacted]"`; `Map` becomes an object, `Set` an array, `BigInt` a string; functions are dropped.
- Left out on purpose: live objects that UI actions carry (DOM nodes, React elements, stores, browser events), class instances nested more than two deep or larger than 5000 values, and anything that would repeat an object it is already inside. So an action like `CONTEXT_MENU_OPEN` is logged with its type and plain fields only. An action too large to be real data is logged as `{ "type": …, "truncated": true }`.

Useful types: `CONNECTION_OPEN` (everything Discord sends on connect: servers, channels, users, relationships), `MESSAGE_CREATE` / `MESSAGE_UPDATE` / `MESSAGE_DELETE`, `LOAD_MESSAGES_SUCCESS` (history you scrolled through), `PRESENCE_UPDATES`, `VOICE_STATE_UPDATES`, `TYPING_START`, `GUILD_MEMBER_LIST_UPDATE`.

Reading without the search script:

```powershell
zstd -dc events-2026-12-08-06-1796709600000.ndjson.zst | Select-Object -First 5
```

```sql
-- DuckDB
SELECT a->>'type' AS type, count(*) FROM read_ndjson('events-*.ndjson.zst') GROUP BY 1 ORDER BY 2 DESC;
```

### Search index: `search.db`

Kept up to date by ClientGateway while Discord runs, and read by its `cache.search` and `cache.messages` methods. `clientGateway/tools/search.mjs` (Node 24 or newer) uses the same file from the command line and can rebuild it from the log. It is derived data: delete it and run `index` to rebuild.

```powershell
node src\userplugins\clientGateway\tools\search.mjs index
```

```powershell
node src\userplugins\clientGateway\tools\search.mjs "pizza OR pineapple" --limit 10
```

Options: `--dir <log folder>`, `--limit <n>`, `--channel <id>`, `--author <id>`, `--json`. Queries use SQLite FTS5 syntax: words, `"exact phrases"`, `prefix*`, `a OR b`, `NOT c`. Every run first indexes events that arrived since the last run.

SQLite tables:

| Table | Columns | Notes |
|---|---|---|
| `messages` | `id` (primary key), `channel_id`, `guild_id`, `author_id`, `author_name`, `timestamp` (ISO 8601), `content`, `deleted` (0/1) | Latest known content per message. An edit overwrites `content`; a delete only sets `deleted` |
| `messages_fts` | `content` | FTS5 index over `messages.content`, joined by `rowid` |
| `files` | `name` (primary key), `lines` | How many lines of each log file are indexed |
| `voice_events` | `id`, `t` (Unix ms), `type`, `user_id`, `channel_id`, `guild_id`, `data` (JSON or null) | One row per join, leave, move, mute, deafen, stream, camera, speaking and call start or end. The types are listed under `cache.voiceEvents` in ClientGateway's PROTOCOL.md |

The `files` table is only used by the script. Messages come from `MESSAGE_CREATE` (not the optimistic copy of your own sends), `MESSAGE_UPDATE`, `LOAD_MESSAGES_SUCCESS`, `MESSAGE_DELETE` and `MESSAGE_DELETE_BULK`.

## YoutubeMusic: browser to Discord

No stored data. The browser script posts JSON to `http://127.0.0.1:8498/` every two seconds; only requests from `https://music.youtube.com` are accepted:

```json
{ "title": "…", "artist": "…", "album": "…", "artwork": "https://…", "url": "https://music.youtube.com/watch?v=…",
  "duration": 215.4, "position": 12.8, "paused": false }
```

`duration` and `position` are in seconds.

## RewindCall: `Documents\Discord Call Clips\`

Not under `%APPDATA%\Vencord\`. One file per saved clip, named `<YYYY-MM-DD HH-MM-SS> <call name>.wav` (time of saving in UTC): 16-bit mono PCM at the sample rate Discord's renderer runs at (normally 48 kHz), your mic and the PC's audio mixed. The 5-minute buffer itself is never written to disk. One setting is kept in `settings.json`: `startSecondsFromEnd` (number).

## CallRecorder: `Documents\Discord Call Recordings\`

Not under `%APPDATA%\Vencord\`, so back this folder up separately. One folder per recording, named `<YYYY-MM-DD HH-MM-SS> <call name>` (start time in UTC):

| File | Content |
|---|---|
| `mic.webm` | Your microphone, Opus in WebM. Silent while you are muted in Discord (checked every 10 seconds) |
| `others.webm` | Everything your PC played, Opus in WebM, stereo 48 kHz. This is the call, but also game sound, music and the reminder beep |
| `timeline.jsonl` | One JSON event per line, see below |
| `meta.json` | The call and the people in it |

Both audio files start at the same moment, so the same offset means the same instant in both. The files are written in 5 second chunks and have no duration header; ffmpeg and Whisper read them fine, and `ffmpeg -i mic.webm -c copy fixed.webm` adds one.

`timeline.jsonl`, with `t` in milliseconds since the recording started:

```json
{"t": 0, "type": "present", "userId": "…"}
{"t": 5120, "type": "speaking", "userId": "…", "speaking": true}
{"t": 7480, "type": "speaking", "userId": "…", "speaking": false}
{"t": 61200, "type": "join", "userId": "…"}
{"t": 90400, "type": "leave", "userId": "…"}
```

- `present`: someone who was already in the call when recording started.
- `speaking`: Discord's own voice activity for that person, including you. Use these spans to label who is talking in `others.webm`.
- Timeline events are written every 10 seconds.

`meta.json`:

```json
{ "startedAt": "ISO 8601", "endedAt": "ISO 8601, or null if Discord closed mid-recording",
  "channelId": "…", "channelName": "… or null for a DM", "guildName": "… or null",
  "recordedBy": "your user id", "users": { "<userId>": "display name" },
  "files": { "mic": "mic.webm", "others": "others.webm", "timeline": "timeline.jsonl" } }
```
