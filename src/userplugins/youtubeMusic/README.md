# YoutubeMusic

Shows the track playing on music.youtube.com in your browser as a "Listening to YouTube Music" status, with title, artist, cover and progress. The status clears when you pause, close the tab, or while Spotify is playing.

## Setup

1. Enable the plugin and fully restart Discord.
2. Install `browser/youtube-music.user.js` in a userscript manager such as Tampermonkey.
3. Open music.youtube.com. If the browser asks whether the site may reach devices on your local network, allow it.

## How it works

The userscript posts the current track to `http://127.0.0.1:8498/` every two seconds. The plugin's native part runs that small server; it listens only on this PC and only accepts requests from `https://music.youtube.com`. The plugin polls it every three seconds and sets a local rich presence activity, resending only when the track changes or you seek.

The port is set in both `native.ts` and the userscript; change both if 8498 is taken. The message format is in [PLUGIN_DATA.md](../../../PLUGIN_DATA.md).
