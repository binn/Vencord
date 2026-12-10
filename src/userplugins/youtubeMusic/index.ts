/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import definePlugin, { PluginNative } from "@utils/types";
import { Activity } from "@vencord/discord-types";
import { ActivityFlags, ActivityType } from "@vencord/discord-types/enums";
import { ApplicationAssetUtils, FluxDispatcher, SpotifyStore } from "@webpack/common";

const Native = VencordNative.pluginHelpers.YoutubeMusic as PluginNative<typeof import("./native")>;
const logger = new Logger("YoutubeMusic");

// Vencord's rich presence application, also used by MusicRichPresence
const APPLICATION_ID = "1108588077900898414";
const POLL_INTERVAL_MS = 3000;
// The browser script reports every 2 seconds, so longer silence means the tab was closed
const STALE_AFTER_MS = 15_000;
const SEEK_THRESHOLD_MS = 3000;

let interval: ReturnType<typeof setInterval> | undefined;
// What the current presence shows, to only resend when the track changes or you seek
let shown: { track: string; start: number; } | null = null;

function setActivity(activity: Activity | null) {
    FluxDispatcher.dispatch({
        type: "LOCAL_ACTIVITY_UPDATE",
        activity,
        socketId: "YoutubeMusic"
    });
}

function clearActivity() {
    if (!shown) return;
    shown = null;
    setActivity(null);
}

async function update() {
    const nowPlaying = await Native.getNowPlaying();

    const isPlaying = nowPlaying?.title
        && !nowPlaying.paused
        && Date.now() - nowPlaying.updatedAt < STALE_AFTER_MS
        && SpotifyStore.getActivity() == null;
    if (!nowPlaying || !isPlaying) return clearActivity();

    const track = `${nowPlaying.title}\n${nowPlaying.artist}`;
    const start = nowPlaying.updatedAt - nowPlaying.position * 1000;
    if (shown?.track === track && Math.abs(shown.start - start) < SEEK_THRESHOLD_MS) return;
    shown = { track, start };

    const [artwork] = nowPlaying.artwork
        ? await ApplicationAssetUtils.fetchAssetIds(APPLICATION_ID, [nowPlaying.artwork])
        : [];

    setActivity({
        application_id: APPLICATION_ID,
        name: "YouTube Music",
        type: ActivityType.LISTENING,
        flags: ActivityFlags.INSTANCE,
        details: nowPlaying.title,
        state: nowPlaying.artist || undefined,
        details_url: nowPlaying.url || undefined,
        assets: artwork ? { large_image: artwork, large_text: nowPlaying.album || undefined } : undefined,
        timestamps: nowPlaying.duration
            ? { start, end: start + nowPlaying.duration * 1000 }
            : { start }
    } as Activity);
}

export default definePlugin({
    name: "YoutubeMusic",
    description: "Shows what you're listening to on YouTube Music in your browser as your status. Hidden while Spotify is playing. Needs the browser script from the plugin's browser folder.",
    authors: [{ name: "binn", id: 0n }],

    async start() {
        await Native.startServer();
        interval = setInterval(() => update().catch(e => logger.error("Failed to update presence", e)), POLL_INTERVAL_MS);
    },

    stop() {
        clearInterval(interval);
        clearActivity();
        Native.stopServer();
    }
});
