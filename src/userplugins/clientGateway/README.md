# ClientGateway

A local API for your running Discord client. Scripts, MCP servers and AI agents on your PC can
read your DMs, unreads and Inbox, send and react, work with threads and forums, see who's in
voice, moderate servers you run, and get live events, all through the Discord client you're
already signed into. Nothing goes through a bot account and nothing leaves your machine.

- **Protocol reference:** [PROTOCOL.md](PROTOCOL.md): every method, parameter, error and event.
- **REST API:** [REST.md](REST.md) and [openapi.json](openapi.json): the same methods as resource routes under `/v3/`, plus an HTTP event stream.
- **Desktop only:** the server runs in Discord's main process (Vencord desktop or Vesktop).

## Setup
1. Turn on **ClientGateway** in Vencord → Plugins.
2. It starts listening on `127.0.0.1:47823` with a generated API key, and writes both to
   `~/.discord-client-gateway.json` so programs can find it.
3. Point your program at it:

```powershell
$c = Get-Content ~/.discord-client-gateway.json | ConvertFrom-Json
Invoke-RestMethod -Method Post "http://127.0.0.1:$($c.port)/rpc" `
  -Headers @{ Authorization = "Bearer $($c.apiKey)" } `
  -Body '{"id":1,"method":"notifications.summary"}'
```

## What it can do
| area | examples |
|---|---|
| Reading | DMs, channels, servers, members, message history, search, pins |
| Inbox | unread channels and messages, Inbox → Mentions, message requests, a notification summary |
| Writing | send (with attachments and replies), edit, delete, react, pin, drafts, read markers |
| Threads & forums | list, create, join, archive; forum tags and posts |
| Voice | who's in which channel or call; join, leave, mute, deafen yourself; devices, volumes, connection quality |
| Camera & screenshare 🎥 | turn your camera on or off, share a screen or window, stop sharing (off by default) |
| Local cache | search and read every message the client has seen, without asking Discord |
| Presence | statuses and games of friends and server members; set your own status |
| Outreach 🤝 | friend requests, opening DMs, joining servers, profile edits (off by default) |
| Moderation 🛡️ | kick, ban, timeout, roles, nicknames, channel settings (off by default) |
| Events | new messages, mentions, reactions, voice changes, new threads, with replay after reconnects |

## Local cache
With the **Local cache** setting on (the default), the plugin logs every event the client
dispatches to `%APPDATA%\Vencord\CacheEverything\` and keeps a SQLite index of the messages.
`cache.search` and `cache.messages` answer from that index without sending anything to Discord.
Login tokens, passwords and MFA tickets are redacted before writing. The files contain other
people's messages, so keep them private.

The same index works from the command line (Node 24 or newer):
```powershell
node tools\search.mjs "pizza OR pineapple" --limit 10
```
File formats are in `PLUGIN_DATA.md` at the repo root.

## Safety
It drives a real user account, so it's built to keep an automation from looking like a selfbot:

- **Spam guard (on by default).** Refuses sends that look like spam before they reach Discord:
  too many messages per minute, messaging many different DMs, the same text in many channels,
  repeats, mass mentions and `@everyone`. Every limit is a setting.
- **Rate limits are respected.** When Discord says slow down, the gateway remembers it and
  refuses repeats locally until the cooldown ends, instead of retrying.
- **Captchas are never solved or bypassed.** The call fails with `captcha_required` and you
  get a toast; do the action yourself in Discord.
- **Risky areas are opt-in.** Outreach and moderation are off until you turn them on.
  **Read-only** mode blocks every write.
- **Local only.** Bound to 127.0.0.1, API key required by default, and any request from a web
  page (an `Origin` header) is refused.
- **Not exposed at all:** your token, password, email, 2FA, sessions, and bulk "send to many".

Automating a user account is against Discord's Terms of Service. Use this for your own
assistance and tooling, keep the spam guard on, and expect Discord to act on accounts that
misuse it.

## Settings
| setting | default | |
|---|---|---|
| Port | 47823 | |
| Require API key / API key | on / generated | clear the key to make a new one |
| Read-only | off | |
| Allow outreach | off | 🤝 methods |
| Allow moderation | off | 🛡️ methods |
| Spam guard | on | plus one setting per limit; see [PROTOCOL.md](PROTOCOL.md#spam-guard) |

## Development
```powershell
node --test "src/userplugins/clientGateway/*.test.mjs"
```
Tests cover the HTTP/WebSocket server, the spam guard, the validators and the event buffer; the
Discord-facing parts need a running client. The files are laid out in the header comment of
`index.ts`.
