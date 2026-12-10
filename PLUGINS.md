# My Vencord plugins and changes

This is binn's fork of Vencord ([binn/Vencord](https://github.com/binn/Vencord)), kept in sync with upstream [Vendicated/Vencord](https://github.com/Vendicated/Vencord). The plugins are in `src/userplugins/`, which this fork tracks in git; two upstream plugins are modified in place. Each plugin folder has its own `README.md`. Data formats and file locations are in [PLUGIN_DATA.md](PLUGIN_DATA.md).

Build with `pnpm build --dev`. Plugins with a `native.ts` need a full Discord restart to load; the rest load with Ctrl+R.

## Keeping up with upstream

Run `.\update-fork.ps1` from the repo root. It merges the latest upstream `main`, reinstalls, builds and pushes to the fork. `-NoPush` skips the push. It stops if you have uncommitted changes or if the merge conflicts.

Remotes: `origin` is upstream (Vendicated/Vencord), `fork` is binn/Vencord. Everything lives on `main`.

## Adding a plugin

Make a folder in `src/userplugins/<name>/` with an `index.ts` or `index.tsx`, build, and commit it. It is tracked automatically. Add a row to the table below.

## Plugins

| Plugin | What it does | How it works | Docs |
|---|---|---|---|
| **ClientGateway** | Local WebSocket and HTTP API over the running Discord client, for scripts and AI agents: messages, threads, voice, moderation, live events. It also logs every event the client dispatches and keeps a searchable message index (this was the separate CacheEverything plugin) | Calls the client's own stores and actions. A native server on this PC; a spam guard of sliding-window limits; rate limits and captchas are reported, never worked around. A Flux interceptor feeds the event log and a SQLite index that the cache methods answer from | [README](src/userplugins/clientGateway/README.md), [PROTOCOL](src/userplugins/clientGateway/PROTOCOL.md) |
| **SpeechToText** | Mic button in the chat bar; speech becomes text in the message box | Records in the renderer, sends the audio to an OpenRouter transcription or chat model from the native side | [README](src/userplugins/speechToText/README.md) |
| **FakeStatus** | Others see a different status from your real one (default: you are on Do Not Disturb, they see Idle) | Patches the gateway socket so only the status sent to Discord is swapped | [README](src/userplugins/fakeStatus/README.md) |
| **Snappy** | Performance fixes: stops the looping Quest promo videos and hides the promo | A `play` listener that pauses those videos, plus CSS | [README](src/userplugins/snappy/README.md) |
| **TraceHide** | Hides chosen people and servers from DMs, friends list, server list, notifications and calls, with a secret inbox and auto-hide while screensharing | Patches on Discord's DM, read-state and friends stores and the notification check; CSS for servers; a Flux interceptor for calls | [README](src/userplugins/traceHide/README.md) |
| **FakeBlock** | Unfriend and Block only happen for real while holding Shift; otherwise the person just shows as removed for 10 minutes | One patch on the relationship actions; the fake replays the gateway's own events locally | [README](src/userplugins/fakeBlock/README.md) |
| **PinFriendsList** | Your own categories of pinned friends at the top of the friends list, shown even when offline | Inserts one section per category in the friends list component, from a cached lookup of the pins | [README](src/userplugins/pinFriendsList/README.md) |
| **DmHistory** | Remembers every DM you have had open; closed ones stay in the DM list, greyed out, and reopen on click | Saves channel, person, name and avatar in settings; two patches add and draw the closed rows | [README](src/userplugins/dmHistory/README.md) |
| **MaxCalls** | Watch voice channels without joining and get notified (desktop, and phone through a webhook) when someone joins | Checks the voice state updates the client already receives against a watch list | [README](src/userplugins/maxCalls/README.md) |
| **YoutubeMusic** | Shows the YouTube Music track from your browser as a listening status; hidden while Spotify plays | A userscript posts the track to a local server in the plugin's native part; the plugin sets a rich presence activity | [README](src/userplugins/youtubeMusic/README.md) |
| **CallRecorder** | Records the call you are in: your mic and everything you hear as separate files, plus a who-spoke-when timeline | Two `MediaRecorder`s in the renderer; speaking events from Discord make the timeline | [README](src/userplugins/callRecorder/README.md) |
| **RewindCall** | Replays the last 5 minutes of the call you are in from a button next to the back and forward arrows: scrub, play while deafened, save a clip | Mic and system audio mixed into an in-memory ring buffer; the player wraps a copy in a WAV header | [README](src/userplugins/rewindCall/README.md) |
| **RecentUnreplied** | Lists the recent DMs you have not replied to, read or not, with their last few messages and a reply box under each | Compares the newest message of your recent DMs with your own id, loading unopened DMs one at a time; replies through the normal send | [README](src/userplugins/recentUnreplied/README.md) |
| **UserKit** | Moves TraceHide, Pin to Friends List, View Avatar, Pin DMs, friend nickname, note and favorites into one User Kit submenu of the user right-click menu | A global context-menu patch that runs after the other plugins' and regroups their items | [README](src/userplugins/userKit/README.md) |

## Changes to upstream plugins

| Plugin | Change | Why |
|---|---|---|
| **PinDMs** (`src/plugins/pinDms`) | Remembers who a pinned DM was with when it is closed, and lists closed pinned DMs in the plugin's settings with **Open** and **Unpin** buttons. New file `components/ClosedPins.tsx`; edits in `data.ts`, `index.tsx`, `styles.css` | A closed pinned DM could not be reopened from Discord, because only its channel id was saved |
| **XSOverlay** (`src/plugins/xsOverlay/index.tsx`) | 60 second reconnect backoff in `sendToOverlay` | Without it the plugin retried a dead socket constantly and cost CPU |

These are the only parts that can conflict when updating from upstream.

## Not yet run in Discord

Written and building, but not exercised in the live client: FakeBlock, PinFriendsList, DmHistory, MaxCalls, YoutubeMusic, ClientGateway's local cache (its search script and queries were tested on generated files), CallRecorder (its audio capture was tested, the file writing was not), RecentUnreplied, RewindCall, UserKit, the PinDMs change, TraceHide's server hiding and PinDMs support, and ClientGateway's newer voice methods.
