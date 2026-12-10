/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Snappy — performance fixes found by profiling a real, slow client.
 *
 * Quest promos: the Quest card in the user panel (bottom-left) loops a 720p video plus a
 * reward-tile video forever, even when you never look at it. Measured: ~19% of a CPU core.
 * Hiding it with CSS isn't enough (hidden videos keep decoding), so we also pause them:
 * a single capturing `play` listener on the document (media events don't bubble, but they
 * do capture) catches every promo video the moment it starts, with no polling and no
 * MutationObserver over the whole page.
 */

import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";

import style from "./snappy.css?managed";

/** Videos that belong to Quest promos. Class names are hashed per build, so match the prefix. */
const PROMO_VIDEOS = [
    '[class*="questPromoContent_"] video',
    'video[class*="heroAsset_"]',
    'video[class*="questRewardTileAsset_"]',
].join(", ");

const settings = definePluginSettings({
    pausePromoVideos: {
        type: OptionType.BOOLEAN,
        description: "Pause Quest promo videos (the biggest saving: they loop forever otherwise).",
        default: true,
    },
});

function pause(v: HTMLVideoElement) {
    v.autoplay = false;
    v.pause();
}

function onPlay(e: Event) {
    if (!settings.store.pausePromoVideos) return;
    const v = e.target;
    if (v instanceof HTMLVideoElement && v.matches(PROMO_VIDEOS)) pause(v);
}

export default definePlugin({
    name: "Snappy",
    description: "Performance fixes: hides the Quest promo in the user panel and stops its looping videos.",
    authors: [{ name: "binn", id: 0n }],
    settings,
    managedStyle: style,

    start() {
        document.addEventListener("play", onPlay, true);
        document.querySelectorAll<HTMLVideoElement>(PROMO_VIDEOS).forEach(pause);
    },

    stop() {
        document.removeEventListener("play", onPlay, true);
    },
});
