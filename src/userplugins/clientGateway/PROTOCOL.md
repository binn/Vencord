# ClientGateway protocol v3

A local API for the running Discord desktop client, served by the **ClientGateway**
Vencord plugin. Discord must be open with the plugin on.

**What changed in v3:** a REST API under `/v3/` (see [REST.md](REST.md)), an event stream over
plain HTTP (`GET /v3/events`), subscription filters, the `dm.message`, `reply` and `voice.speaking`
events, the local cache (`cache.*`), more voice methods, and camera and screenshare control. Every v2 call still works the same way.

**What changed in v2:** `batch`, event sequence numbers and replay (`seq`, `since`), the
spam guard (`spam_guard` errors, `safety.status`), threads and forums, voice, moderation, and
the `voice.update`, `thread.create` and `spam_guard.blocked` events. Every v1 call still works
the same way; event frames gained a `seq` field.

**Contents:** [Connecting](#connecting) · [Settings](#settings-vencord--plugins--clientgateway) ·
[Framing](#framing) · [Errors](#error-codes) · [Shapes](#shared-shapes) · [Methods](#methods) ·
[Spam guard](#spam-guard) · [Rate limits & captchas](#rate-limits--captchas) · [Events](#events-websocket-only)

## Quick start
```js
// Node 22+: built-in WebSocket and fetch.
const cfg = JSON.parse(require("fs").readFileSync(require("os").homedir() + "/.discord-client-gateway.json"));
const ws = new WebSocket(`ws://127.0.0.1:${cfg.port}/?key=${cfg.apiKey}`);
ws.onopen = () => {
    ws.send(JSON.stringify({ id: 1, method: "unreads.list", params: { limit: 10 } }));
    ws.send(JSON.stringify({ id: 2, method: "events.subscribe", params: { events: ["mention"] } }));
};
ws.onmessage = e => console.log(JSON.parse(e.data));
```

## Connecting

The plugin writes `~/.discord-client-gateway.json` when it starts:
```json
{ "name": "ClientGateway", "protocol": 3, "port": 47823, "apiKey": "<64 hex>" | null, "pid": 1234 }
```
`apiKey` is `null` when **Require API key** is off. The file is removed when Discord quits, and
is written with owner-only permissions where the OS supports it.

One port, two transports:

| | URL | Notes |
|---|---|---|
| WebSocket | `ws://127.0.0.1:<port>/` | many requests per connection, plus events |
| HTTP | `POST http://127.0.0.1:<port>/rpc` | one request per call, no events |

**Auth.** Use `Authorization: Bearer <key>`, or `?key=<key>` for clients that can't set headers, like Node's built-in `WebSocket`. If **Require API key** is off, send nothing.

**Refused connections:**
- `401`: wrong or missing key.
- `403`: any request with an `Origin` header, which shuts out browsers and web pages.
- `403`: any `Host` other than `127.0.0.1` / `localhost` / `[::1]` on the configured port.

## Settings (Vencord → Plugins → ClientGateway)
| setting | default | |
|---|---|---|
| Port | `47823` | |
| Require API key | on | off → no auth |
| API key | auto-generated | clear it to generate a new one |
| Read-only | off | blocks every method marked ✏️ with `read_only` |
| Allow outreach | **off** | enables the methods marked 🤝; while off they return `disabled` |
| Allow moderation | **off** | enables the methods marked 🛡️; while off they return `disabled` |
| Allow voice | **off** | enables the methods marked 🎙️ (join, unmute, mic device/mode/volume); while off they return `disabled` |
| Attachment folder | empty = `ClientGateway/uploads` in your user folder | `path` attachments must be inside it |
| Allow camera & screenshare | **off** | enables the methods marked 🎥; while off they return `disabled` |
| Local cache | **on** | logs every event and indexes messages for the `cache.*` methods |
| Spam guard | **on** | see [Spam guard](#spam-guard); each limit is its own setting, 0 turns it off |

Changing the port or the key restarts the server. Re-read the discovery file whenever you reconnect.

## Framing
Request (one JSON object per WS text frame, or the HTTP body):
```json
{ "id": 1, "method": "messages.list", "params": { "channelId": "…" } }
```
Response: `{ "id": 1, "result": … }` or `{ "id": 1, "error": { "code": "…", "message": "…", "data"?: { … } } }`.
Over WebSocket, responses can arrive out of order, so match them by `id`. Over HTTP the status is always 200 once auth passes, and errors come back in the JSON body.

Event frames (WebSocket only, no `id`):
```json
{ "event": "mention", "seq": 1042, "data": { …Message } }
```

**Batching.** `batch` runs up to 20 calls in order in one round trip:
```json
{ "id": 7, "method": "batch", "params": { "stopOnError": false, "calls": [
    { "method": "unreads.list", "params": { "limit": 5 } },
    { "method": "notifications.summary" } ] } }
```
Result: `{ "results": [ { "result": … } | { "error": … }, … ], "completed": 2 }`. Each call is
checked exactly as if sent alone (read-only, switches, cooldowns, spam guard), so batching saves
round trips but never gets past a limit. `batch` and `events.*` can't be batched.

## Error codes
| code | meaning |
|---|---|
| `bad_request` | bad JSON, missing/invalid params |
| `unknown_method` | no such method |
| `read_only` | write method while Read-only is on |
| `disabled` | 🤝 / 🛡️ method while Allow outreach / Allow moderation is off: ask the user to enable it |
| `spam_guard` | refused locally because it looks like spam; **nothing was sent to Discord**. `data: { rule, retryAfter }`. `retryAfter: 0` means waiting won't help (change the message). See [Spam guard](#spam-guard) |
| `captcha_required` | Discord wants a human check. **Tell the user** to open Discord and do that action themselves (they also get a toast in Discord), then retry. `data: { service }` |
| `rate_limited` | Discord rate limit. **Wait `data.retryAfter` seconds** before retrying, and tell the user if it's long. `data: { retryAfter, global, cached? }` |
| `discord_not_ready` | Discord still loading or reloading, or no answer within 120 s (often a captcha or dialog waiting for the user) |
| `not_found` | channel/message/user unknown to the client or Discord |
| `forbidden` | Discord returned 403 (no permission) |
| `too_long` | `content` over 2000 characters |
| `unsupported` | something Discord doesn't allow for user accounts (e.g. `embeds` on `messages.send`) |
| `discord_error` | any other Discord failure (rate limit, blocked, …) |
| `internal` | plugin bug |

## Shared shapes
**Channel**
```json
{ "id", "kind": "dm|group|text|voice|announcement|thread|forum|stage|category|media|other", "type": 0,
  "name", "guildId" | null, "guildName" | null, "parentId" | null,
  "recipients": [User] /* DMs only */, "lastMessageId" | null, "lastMessageAt": "ISO" | null }
```
**User** `{ "id", "username", "globalName" | null, "bot" }`

**Thread** (threads and forum posts)
```json
{ "id", "name", "kind": "thread|private_thread|announcement_thread", "parentId", "guildId",
  "ownerId", "messageCount", "memberCount", "archived", "locked", "createdAt", "lastMessageAt",
  "tags": ["tagId"] }
```

**VoiceState**
```json
{ "user": User, "channelId", "selfMute", "selfDeaf", "serverMute", "serverDeaf",
  "streaming", "video", "suppressed", "joinedAt": "ISO" | null }
```

**Message**
```json
{ "id", "channelId", "guildId" | null,
  "author": { "id", "username", "globalName" | null, "bot", "isSelf" },
  "content", "timestamp", "editedAt" | null, "type", "replyToMessageId" | null,
  "mentionsSelf", "mentionEveryone",
  "attachments": [{ "filename", "url", "contentType" | null, "size" }],
  "embeds": 0, "stickers": ["name"], "reactions": [{ "emoji", "count", "me" }] }
```
Message lists are always **oldest → newest**.

## Methods
✏️ means a write, which **Read-only** mode blocks.

### Client
| method | params | result |
|---|---|---|
| `gateway.info` | — | `{ name, protocol, features[], self: User, readOnly, allowOutreach, allowModeration, spamGuard, methods[], events[] }` |
| `safety.status` | — | `{ enabled, limits, used, paused }`: the spam guard's limits and what's been used. Check it before a burst of sends |
| `batch` | `calls: [{ method, params? }]` (1–20), `stopOnError?` = false | `{ results: [Response], completed }` |
| `users.get` | `userId` | User |
| `guilds.list` | — | `{ guilds: [{ id, name, ownerId }] }` |
| `guilds.get` | `guildId` | `{ id, name, description, ownerId, memberCount, loadedMemberCount, joinedAt, muted, myNick, myRoles, roles: [{ id, name, color }] }` |
| `members.list` | `guildId`, `query?` (name/nick substring), `limit?` 1–1000 = 100 | `{ members: [User + { nick, roles, joinedAt, status }], loaded, total }`. Only members the client has loaded; Discord loads big servers lazily |
| `channels.list` | `guildId` | `{ channels: [Channel] }` |
| `channels.get` | `channelId` | Channel + `{ topic, unreadCount, mentionCount, ackMessageId }` |
| `dms.list` | `limit?` 1–2000 = 25, `unreadOnly?` = false | `{ dms: [Channel + { unreadCount, mentionCount }] }` most recent first |
| `navigation.open` | `channelId?` \| `guildId?`, `messageId?` | `{ ok }`. Switches Discord's view |
| ✏️ `drafts.set` | `channelId`, `content`, `open?` = true | `{ ok }`. Fills the message box, never sends |

### Messages
| method | params | result |
|---|---|---|
| `messages.list` | `channelId`, `limit?` 1–100 = 50, one of `before?` / `after?` / `around?` | `{ channelId, messages: [Message] }` |
| `messages.get` | `channelId` + `messageId`, **or** `link` (a message link) | Message |
| `messages.search` | `guildId` and/or `channelId`, `content?`, `authorId?`, `mentionsUserId?`, `has?` (`link\|embed\|file\|image\|video\|sound\|sticker\|poll`), `offset?` = 0, `oldestFirst?` = false | `{ total, offset, messages: [Message] }`, 25 per page like Discord's search bar. While Discord is still indexing, returns `rate_limited` with `data.indexing: true` |
| `pins.list` | `channelId` | `{ channelId, messages: [Message] }` |
| ✏️ `messages.send` | `channelId`, `content` (optional if attachments), `attachments?`, `replyToMessageId?`, `suppressEmbeds?` = false, `preserveUnread?` = true | `{ messageId, readStateRestored }` |
| ✏️ `messages.pin` / `messages.unpin` | `channelId`, `messageId` | `{ ok }` |
| ✏️ `typing.start` | `channelId` | `{ ok }`, "is typing…" for about 10 s |
| ✏️ `webhooks.send` | `url` (webhook URL), `content?`, `embeds?` (≤10 Discord embed objects), `username?`, `avatarUrl?`, `allowMentions?` = false | `{ messageId, channelId }` |
| ✏️ `messages.edit` | `channelId`, `messageId`, `content` | Message (own messages only) |
| ✏️ `messages.delete` | `channelId`, `messageId` | `{ ok }` |
| ✏️ `reactions.add` / `reactions.remove` | `channelId`, `messageId`, `emoji` (`"👍"` or `"name:id"`) | `{ ok }` |

**Attachments**: up to 10, each `{ filename?, data? (base64) | path? (absolute local path), contentType?, spoiler?, description? }`.
`path` is read by the plugin on this PC, and `filename` defaults to the file's name. It must point inside the **Attachment folder** (see Settings; `gateway.info` returns it as `attachmentFolder`), after resolving `..` and symlinks; anything else fails with `bad_request`. Network paths are refused. `data` has no such limit. Files are uploaded through Discord's own uploader, so Discord's size limits for your account apply.

**Embeds**: Discord drops `embeds` sent from user accounts, so `messages.send` refuses them with `unsupported`. To post real embeds, create a webhook (Server Settings → Integrations → Webhooks) and use `webhooks.send`. It posts as the webhook, not as you, and doesn't involve your account. `suppressEmbeds` turns off link previews on your own messages.

`preserveUnread`: sending normally marks the channel read. If the channel had unread messages, the plugin waits for that, then moves the read marker back to where it was. If you're looking at that channel in Discord at that moment, Discord re-marks it read on its own.

### Unreads & inbox
| method | params | result |
|---|---|---|
| `notifications.summary` | — | `{ unreadDms, unreadDmMessages, unreadGuildChannels, mentions, mentionChannels, friendRequests: { incoming, outgoing }, messageRequests }` |
| `messageRequests.list` | `limit?` 1–200 = 50 | `{ channels: [Channel], total }`, DMs from non-friends waiting in Message Requests |
| `unreads.list` | `limit?` 1–500 = 50, `includeMuted?` = false, `guildId?`, `dmsOnly?` = false, `mentionsOnly?` = false | `{ channels: [Channel + { unreadCount, unreadCountEstimated, mentionCount, muted, ackMessageId, oldestUnreadMessageId }], total }` newest activity first |
| `unreads.messages` | `channelId`, `limit?` 1–100 = 50 | `{ channelId, messages: [Message], hasMore }`: messages after your read marker. Does **not** mark them read |
| `inbox.mentions` | `limit?` 1–100 = 25, `before?`, `guildId?`, `roles?` = true, `everyone?` = true | `{ messages: [Message] }`, Discord's Inbox → Mentions, newest first |
| ✏️ `readState.markRead` | `channelId`, `messageId?` (default latest) | `{ ok }` |
| ✏️ `readState.markUnread` | `channelId`, `messageId`, `mentionCount?` = 0 | `{ ok }`. That message and everything after become unread |

Muted channels are left out of `unreads.list` unless `includeMuted` is set, or they have mentions.

Pending friend requests are in `relationships.list` (`incoming` / `outgoing`).

### Threads & forums
A forum post is a thread in a forum (or media) channel, so the same methods cover both.
| method | params | result |
|---|---|---|
| `threads.list` | `channelId` (text or forum channel), `archived?` = false, `limit?` 1–25 = 25, `offset?` = 0, `sortBy?` `last_message_time\|creation_time` | `{ channelId, threads: [Thread], hasMore, total }` |
| `threads.get` | `threadId` | Thread (from the client's cache) |
| `forums.tags` | `channelId` (forum) | `{ channel, tags: [{ id, name, emoji, moderated }] }` |
| `forums.starterMessage` | `threadId` (a forum post) | Message: the post body |
| ✏️ `threads.create` | `channelId`, `name` (≤100), `autoArchiveMinutes?` (60, 1440, 4320 = default, 10080), then **one of**: `messageId` (thread from a message) · `private?` (standalone thread in a text channel) · `content` + `tagIds?` (forum post) | Thread |
| ✏️ `threads.join` / `threads.leave` | `threadId` | `{ ok }` |
| ✏️ `threads.setArchived` | `threadId`, `archived?` = true, `locked?` | Thread. Needs ownership or Manage Threads |

Read messages in a thread with `messages.list { channelId: threadId }` and reply with
`messages.send { channelId: threadId }`. `threads.create` counts as a message for the spam guard.

### Local cache
Everything the client dispatches is logged to disk, and the messages in it are indexed. These
methods answer from that index and send nothing to Discord, so they are never rate limited. The
cache only knows what this client received while the plugin was running: a missing message
means "not seen", not "doesn't exist". Turn it off with the **Local cache** setting.
| method | params | result |
|---|---|---|
| `cache.status` | — | `{ directory, compression, index: { available, messages } | { available: false, reason } }` |
| `cache.search` | `query` (SQLite FTS5: words, `"exact phrase"`, `prefix*`, `a OR b`, `NOT c`), `channelId?`, `authorId?`, `before?` (ISO timestamp), `limit?` (1-500, default 50) | `{ messages: [CachedMessage] }`, newest first |
| `cache.messages` | `channelId` and/or `authorId`, `before?`, `limit?` | `{ messages: [CachedMessage] }`, newest first |

| `cache.voiceEvents` | `channelId?`, `guildId?`, `userId?`, `types?` (array, or comma-separated in a query), `after?`, `before?` (ISO timestamps), `limit?` (1-1000, default 100) | `{ events: [VoiceEvent] }`, newest first |

`VoiceEvent`: `{ t, at, type, userId, channelId, guildId, data }`. `t` is Unix ms and `at` the same
moment as ISO. Types:

| type | meaning | `data` |
|---|---|---|
| `join`, `leave` | someone entered or left a voice channel or call | |
| `move` | someone switched voice channels | `{ from }`: the channel they left |
| `mute`, `unmute`, `deafen`, `undeafen` | someone changed their own mute or deafen | |
| `server_mute`, `server_unmute`, `server_deafen`, `server_undeafen` | a moderator did it to them | |
| `stream_start`, `stream_stop` | screenshare on or off | |
| `video_on`, `video_off` | camera on or off | |
| `speaking_start`, `speaking_stop` | voice activity, only for the call you are in | |
| `call_start`, `call_end` | a DM or group DM call began or ended. `userId` is null | `call_start`: `{ ringing: [userId] }` |

This covers you as well as everyone else. Mute, deafen, stream and camera events are recorded
only when they change while the person is in a channel, so someone who joins already muted
produces a `join` and no `mute`. Voice channels of servers you are in are covered whether or
not you are in the channel yourself.

`CachedMessage`: `{ id, channelId, guildId, authorId, authorName, timestamp, content, deleted }`. `content`
is the latest known text; `deleted` is true once the client saw the message deleted. Use
`cache.search` instead of `messages.search` whenever what the client has already seen is enough.
The file formats are in `PLUGIN_DATA.md` at the repo root.

### Voice & calls
Voice states come from the client: it knows every voice channel in servers it has loaded, and
DM calls you're part of.
Methods marked 🎙️ can put your mic into a call, so they return `disabled` until **Allow voice** is
turned on. `voice.leave` and `voice.setUserAudio` always work.
| method | params | result |
|---|---|---|
| `voice.states` | `channelId` (voice channel or DM) **or** `guildId` | channel: `{ channel, states: [VoiceState] }` · guild: `{ guildId, channels: [{ channel, states }] }` (occupied channels only) |
| `voice.userState` | `userId` | `{ userId, state: VoiceState \| null }` |
| `voice.self` | — | `{ channel: Channel \| null, selfMute, selfDeaf }` |
| ✏️🎙️ `voice.join` | `channelId` (voice, stage, DM or group DM) | `voice.self` result. In a DM this starts or joins the call, which rings the other person |
| ✏️ `voice.leave` | — | `voice.self` result |
| ✏️🎙️ `voice.setSelf` | `mute?`, `deaf?` (booleans: sets, doesn't toggle) | `voice.self` result |

| `voice.connection` | — | `{ state, channelId, guildId, hostname, averagePing, lastPing, outboundLossRate, voiceBitrate, codecs: [{ type, name, priority }] }`. Null / empty while not connected |
| `voice.devices` | — | `{ input: [{ id, name }], output: [{ id, name }], inputDeviceId, outputDeviceId, inputVolume, outputVolume, mode }` |
| ✏️🎙️ `voice.setDevice` | `input?`, `output?` (device ids from `voice.devices`) | `voice.devices` result |
| ✏️🎙️ `voice.setVolume` | `input?` (0-100), `output?` (0-200) | `voice.devices` result |
| ✏️🎙️ `voice.setMode` | `mode`: `VOICE_ACTIVITY` or `PUSH_TO_TALK` | `voice.devices` result |
| `voice.userAudio` | `userId` | `{ userId, volume, muted }`: how you hear that person |
| ✏️ `voice.setUserAudio` | `userId`, `volume?` (0-200), `mute?` | `voice.userAudio` result. Only changes what you hear |

### Camera & screenshare 🎥
Off by default: the methods marked 🎥 return `disabled` until **Allow camera & screenshare** is
turned on, because everyone in the call sees the result. They work in the call you are in and go
through the same actions as the buttons in the call UI. The API switches video on and off; it does
not carry frames in or out.
| method | params | result |
|---|---|---|
| `camera.get` | — | `{ enabled, deviceId, devices: [{ id, name }] }` |
| ✏️🎥 `camera.set` | `enabled?`, `deviceId?` (from `camera.get`) | `camera.get` result. Turning it on needs a call |
| `screenshare.get` | — | `{ streaming, channelId, streamers: [userId] }` |
| `screenshare.sources` | — | `{ sources: [{ id, name }] }`: screens and windows |
| ✏️🎥 `screenshare.start` | `sourceId` (from `screenshare.sources`), `sound?` (default true) | `screenshare.get` result |
| ✏️🎥 `screenshare.stop` | — | `screenshare.get` result |

Joining connects this Discord client, so audio plays through it exactly like clicking the channel.
There is no audio stream in or out: Discord's voice engine doesn't expose call audio to the client's
JavaScript, so the API can control and observe a call but not listen to it or speak into it.

### Moderation (🛡️ needs **Allow moderation**)
Each method checks your permission in the client first (so you get `forbidden` without a
request), refuses to act on yourself or the server owner, and writes `reason?` (≤512) to the
server's audit log. Discord still enforces role hierarchy.
| method | params | result |
|---|---|---|
| ✏️🛡️ `members.kick` | `guildId`, `userId`, `reason?` | `{ ok }` |
| ✏️🛡️ `members.ban` | `guildId`, `userId`, `deleteMessageSeconds?` 0–604800 = 0, `reason?` | `{ ok }` |
| ✏️🛡️ `members.unban` | `guildId`, `userId`, `reason?` | `{ ok }` |
| ✏️🛡️ `members.timeout` | `guildId`, `userId`, `minutes` (0 removes; max 40320 = 28 days), `reason?` | `{ ok, until }` |
| ✏️🛡️ `roles.add` / `roles.remove` | `guildId`, `userId`, `roleId`, `reason?` | `{ ok }` |
| ✏️🛡️ `members.setNick` | `guildId`, `nick` (≤32, `""` clears), `userId?` (omit for yourself), `reason?` | `{ ok }` |
| ✏️🛡️ `channels.edit` | `channelId`, any of `name`, `topic`, `slowmodeSeconds` (0–21600), `nsfw`, `reason?` | `{ ok, channel: { id, name, topic, slowmodeSeconds, nsfw } }` |

### Presence, status & games
Discord only gives the client presences for **friends** and for server members it has loaded (member lists you've opened, recent chatters, small servers). Searches cover what the client knows, not the whole of Discord.

`scope` is `friends` (default), `guild` (needs `guildId`, and statuses are that server's view), or `all` (every presence the client holds).

| method | params | result |
|---|---|---|
| `presence.get` | `userId`, `guildId?` | `{ user, status, clientStatus: { desktop?, mobile?, web? }, activities: [Activity] }` |
| `presence.search` | `scope?`, `guildId?`, `game?` (name substring, case-insensitive), `activityType?`, `status?` (one or an array), `limit?` 1–1000 = 100 | `{ users: [{ user, status, clientStatus, activities, matchingActivities }], scanned }`. With no filters, returns everyone online |
| `games.list` | `scope?`, `guildId?` | `{ games: [{ name, applicationId, playerCount, players: [User] }] }` most players first |
| ✏️ `presence.setStatus` | `status`: `online\|idle\|dnd\|invisible` | `{ ok }` |
| ✏️ `presence.setCustomStatus` | `text?` (≤128), `emoji?` (unicode), `expiresInMinutes?`. Omit text and emoji to clear | `{ ok, cleared? }` |

**Activity**: `{ type: "playing|streaming|listening|watching|custom|competing", name, applicationId, details, state, emoji, url, startedAt }`

Examples: `presence.search { game: "valorant" }` finds friends playing Valorant. `presence.search { scope: "guild", guildId, activityType: "listening" }` finds people in a server listening to something. `games.list { scope: "guild", guildId }` shows what a server is playing.

### Outreach & account (🤝 needs **Allow outreach**)
These are the actions Discord most often answers with a captcha.
| method | params | result |
|---|---|---|
| `relationships.list` | — | `{ friends, incoming, outgoing, blocked }`, each `[User + { since, nickname }]` (`nickname`: your friend nickname for them) |
| `dms.lookup` | `userIds` (1–2000) | `{ found: { userId: channelId }, missing: [userId] }` from the client's cache. Never creates or reopens a DM |
| `notes.list` | — | `{ notes: { userId: note } }`, your Discord user notes |
| ✏️🤝 `relationships.sendRequest` | `userId` **or** `username` | `{ ok, alreadyFriends? }` |
| ✏️🤝 `relationships.accept` | `userId` (must have an incoming request) | `{ ok }` |
| ✏️🤝 `relationships.remove` | `userId` | `{ ok, hadRelationship }`. Unfriend, decline, cancel or unblock |
| ✏️🤝 `relationships.block` | `userId` | `{ ok }` |
| ✏️🤝 `dms.open` | `userId` | `{ channelId, created }`. An existing DM is returned without calling Discord |
| `invites.get` | `code` (code or full link) | `{ code, guild, channel, inviter, approximateMemberCount, approximatePresenceCount, expiresAt }`, preview only |
| ✏️🤝 `invites.join` | `code` | `{ guildId, channelId, newMember }` |
| ✏️🤝 `guilds.leave` | `guildId` | `{ ok }` |
| ✏️🤝 `profile.update` | any of `globalName` (≤32, `""` clears), `bio` (≤190), `pronouns` (≤40) | `{ ok }` |

Deliberately not available: reading the account token, changing username, email, password, 2FA or sessions, and bulk "send to many" messaging.

## Spam guard
A local layer in front of every write, on by default. It refuses a call **before** it reaches
Discord when it looks like spam, with `error.code: "spam_guard"` and `data: { rule, retryAfter }`.
Each limit is a plugin setting; `0` turns that rule off.

| rule | default | refuses |
|---|---|---|
| `messages` | 12 / min | more messages than this per minute, across all channels |
| `channel` | 5 / min | more than this into one channel |
| `dm_fanout` | 15 / hour | messaging more distinct DMs than this in an hour (replying in DMs you already messaged this hour doesn't count) |
| `duplicate` | 3 channels | the same text (case/spacing ignored, 20+ characters) going to more channels than this within 10 minutes |
| `repeat` | — | the exact same text twice in a row to one channel within a minute |
| `mentions` | 5 | more user/role mentions than this in one message; any `@everyone` / `@here` unless allowed |
| `reactions` | 30 / min | reactions added |
| `outreach` | 5 / hour | 🤝 methods |
| `moderation` | 5 / min | 🛡️ methods |
| `writes` | 60 / min | every other ✏️ method (edits, pins, read markers, typing, …) |
| `captcha_pause` | 30 s | after Discord asks for a captcha, the same kind of action pauses so an agent doesn't retry into it |

"Messages" covers `messages.send`, `threads.create` and `webhooks.send`. Only calls that succeed
are counted. Reads are never limited by the guard. A `spam_guard.blocked` event fires on each
refusal. `safety.status` shows current usage.

**For agents:** treat `spam_guard` like a person telling you to slow down. Wait `retryAfter`
seconds when it's above 0. When it's 0, the message itself is the problem (too many mentions,
same text everywhere); rewrite it or ask the user. Don't work around the guard by splitting,
rewording near-identical text, or switching channels.

## Rate limits & captchas
- **Captchas are never solved or forwarded by the gateway.** When Discord asks for one, the call fails with `captcha_required`, the user gets a toast in Discord, and a `captcha.required` event fires. The agent should tell the user to do that action in Discord, then retry. If Discord shows its own captcha prompt while a call is in flight, the call waits up to 120 s for the user to solve it.
- **Rate limits are respected, not hidden.** A Discord 429 becomes `rate_limited` with `retryAfter`. The gateway remembers the cooldown for that method and target (or globally), and refuses repeat calls locally with `cached: true` until it ends, so a looping agent can't hammer Discord. A `rate_limited` event fires each time Discord actually limits a call.

## Events (WebSocket, or the HTTP event stream)
| method | params | result |
|---|---|---|
| `events.subscribe` | `events: string[]`, `since?` (a `seq`), `filter?` | `{ events, filter, seq }`, plus `{ replayed, gap }` when `since` is given |
| `events.unsubscribe` | `events: string[]` | `{ events, seq }` |

**Filters.** `filter: { channelIds?, guildIds?, userIds? }` narrows a connection to events about
those channels, servers or people. Each list means "any of these", and the lists combine with
"and". The ids are read from the event's `channelId`, `guildId`, and `userId` / `author.id` /
`user.id`. An event without the id a filter asks about is not delivered, so a channel filter also
drops presence and relationship events. A connection has one filter: a later `events.subscribe`
with a `filter` replaces it, `filter: null` removes it, and leaving `filter` out keeps it. Replayed
events go through the filter too.

**HTTP event stream.** `GET /v3/events` is a Server-Sent Events stream for clients that don't
want a WebSocket:
```
GET /v3/events?events=dm.message,reply&channelId=<id>,<id>&guildId=<id>&userId=<id>&since=<seq>
```
Every query param is optional; without `events` you get `*`. The first event is `subscribed` with
the `events.subscribe` result (or `error`, after which the stream closes). Each event after that
is `id: <seq>`, `event: <name>`, `data: <the same JSON frame a WebSocket receives>`. A reconnecting
`EventSource` sends `Last-Event-ID`, which is used as `since`. A `: ping` comment is sent every 25
seconds. Note that browsers are refused (any `Origin` header), so this is for scripts and agents.

Every event carries a `seq` that only grows while Discord is running. Keep the last one you saw;
after reconnecting, subscribe with `since: <that seq>` and the missed events are sent right after
the reply, oldest first. The plugin holds the last 1000 events, and keeps a closed connection's
subscriptions active for 5 minutes so events keep being recorded while it reconnects. If
`gap: true`, some were lost: re-read state (`unreads.list`, `inbox.mentions`) instead. `seq`
restarts from 1 when Discord restarts (the discovery file's `pid` changes too).

| event | data |
|---|---|
| `message.create` | Message. Every new message the client sees (busy, can be a lot) |
| `message.update` | Message (may be partial) |
| `message.delete` | `{ id, channelId, guildId }` |
| `mention` | Message, for anything that would ping you: a DM from someone else, an @you, @everyone, or one of your roles |
| `dm.message` | Message plus `{ isGroup, quietMinutes }`: a message from someone else in a DM or group DM. `quietMinutes` is how long that DM had been silent (your own messages count), or `null` if this session hasn't seen an earlier message there. A large or `null` value marks the start of a conversation |
| `reply` | Message plus `{ repliedTo: Message }`: someone replied to one of your messages, anywhere |
| `reaction.add` | `{ channelId, messageId, userId, emoji, isSelf }` |
| `reaction.remove` | `{ channelId, messageId, userId, emoji }` |
| `relationship.add` | `{ user, type: friend\|blocked\|incoming_request\|outgoing_request }`. A new friend request arrives as `incoming_request` |
| `relationship.remove` | `{ userId, type }` |
| `presence.update` ⚠️ | `{ userId, guildId, status, activities }`, which can be very busy |
| `typing.start` ⚠️ | `{ channelId, userId }` |
| `rate_limited` | `{ method, retryAfter, global }` |
| `captcha.required` | `{ method }`. Tell the user to go to Discord |
| `spam_guard.blocked` | `{ method, rule, retryAfter }` |
| `voice.update` | `{ userId, guildId, channelId, previousChannelId, selfMute, selfDeaf, streaming }`. `channelId: null` means they left |
| `voice.speaking` ⚠️ | `{ userId, speaking }`: someone in your current call started or stopped talking |
| `thread.create` | Thread: a new thread or forum post |
| `*` | all of the above **except** ⚠️ ones, which must be subscribed to by name |

Subscriptions belong to the connection. They end 5 minutes after it closes (see replay above).
