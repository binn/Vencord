/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * TraceHide screenshare tracking: whether you're sharing your screen right now, and auto mode.
 *
 * STREAM_START is dispatched the moment you click Go Live, before anything is captured, so auto
 * mode turns hiding on then ("just before"). STREAM_CREATE / STREAM_DELETE come from the server
 * once the stream exists / ends; they cover streams started elsewhere and every way of stopping.
 * Stream keys end with the streamer's user id, which is how we tell our stream from others'.
 */

import { ApplicationStreamingStore } from "@webpack/common";

import { isActive, notify, selfId, setActive, settings } from "./store";

let sharing = false;
/** True while hiding is on only because auto mode turned it on; then stopping turns it off. */
let autoTurnedOn = false;

export const isSharing = () => sharing;

const mine = (streamKey: string | undefined) => !!streamKey && !!selfId() && streamKey.endsWith(`:${selfId()}`);

function startedSharing() {
    if (!sharing) {
        sharing = true;
        notify();
    }
    if (settings.store.autoOnScreenshare && !isActive()) {
        autoTurnedOn = true;
        setActive(true);
    }
}

function stoppedSharing() {
    if (sharing) {
        sharing = false;
        notify();
    }
    if (autoTurnedOn) {
        autoTurnedOn = false;
        if (isActive()) setActive(false);
    }
}

export const streamFlux = {
    STREAM_START: () => startedSharing(),
    STREAM_CREATE: ({ streamKey }: { streamKey: string; }) => { if (mine(streamKey)) startedSharing(); },
    STREAM_STOP: ({ streamKey }: { streamKey?: string; }) => { if (!streamKey || mine(streamKey)) stoppedSharing(); },
    STREAM_DELETE: ({ streamKey }: { streamKey: string; }) => { if (mine(streamKey)) stoppedSharing(); },
};

/** Picks up a stream that was already running when the plugin started. */
export function initStreamState() {
    sharing = !!ApplicationStreamingStore.getCurrentUserActiveStream?.();
    autoTurnedOn = false;
}
