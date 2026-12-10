/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — camera and screenshare in the call you're in.
 *
 * These switch your camera or a screenshare on and off through the client's own actions, the
 * same as the buttons in the call UI. Everyone in the call sees the result, so the writes are
 * off until "Allow camera & screenshare" is turned on. The API controls the video; it does not
 * carry frames in or out.
 */

import { findByCodeLazy, findByPropsLazy, findStoreLazy } from "@webpack";
import { ChannelStore, MediaEngineStore, SelectedChannelStore, UserStore } from "@webpack/common";

import { bool, GatewayError, optStr, Params, sleep } from "../util";

const AudioActions = findByPropsLazy("toggleSelfMute", "setVideoEnabled");
const ApplicationStreamingStore = findStoreLazy("ApplicationStreamingStore");
// Discord's own "go live" and "stop streaming", found by the events they dispatch
const startStream = findByCodeLazy('type:"STREAM_START"', "streamType:");
const stopStream = findByCodeLazy('type:"STREAM_STOP"');

interface CaptureSource { id: string; name: string; }

function voiceChannel() {
    const channelId = SelectedChannelStore.getVoiceChannelId();
    if (!channelId) throw new GatewayError("bad_request", "You are not in a voice channel or call");
    return ChannelStore.getChannel(channelId);
}

function camera() {
    const store: any = MediaEngineStore;
    return {
        enabled: !!store.isVideoEnabled(),
        deviceId: store.getVideoDeviceId() ?? null,
        devices: Object.values<any>(store.getVideoDevices()).filter(d => !d.disabled).map(d => ({ id: d.id, name: d.name })),
    };
}

async function sources(): Promise<CaptureSource[]> {
    const capture = (window as any).DiscordNative?.desktopCapture;
    if (!capture?.getDesktopCaptureSources) throw new GatewayError("unsupported", "Screen capture is only available in the desktop app");
    const list: CaptureSource[] = await capture.getDesktopCaptureSources({ types: ["screen", "window"] });
    return list.map(({ id, name }) => ({ id, name }));
}

function screenshare() {
    const own = ApplicationStreamingStore.getCurrentUserActiveStream();
    const channelId = SelectedChannelStore.getVoiceChannelId();
    return {
        streaming: !!own,
        channelId: own?.channelId ?? null,
        // Everyone sharing in your current call, you included
        streamers: channelId
            ? ApplicationStreamingStore.getAllApplicationStreamsForChannel(channelId).map((s: any) => s.ownerId as string)
            : [],
    };
}

// The key Discord identifies a stream by
function streamKey({ streamType, guildId, channelId, ownerId }: any) {
    return streamType === "guild" ? `guild:${guildId}:${channelId}:${ownerId}` : `call:${channelId}:${ownerId}`;
}

export const videoMethods = {
    /** Your camera: whether it is on, which one is selected, and the cameras available. */
    "camera.get": () => camera(),

    /** Turn your camera on or off in the current call and/or pick the camera: `{ enabled?, deviceId? }`. */
    "camera.set": async (p: Params) => {
        const deviceId = optStr(p, "deviceId", 200);
        if (p.enabled === undefined && deviceId === undefined) throw new GatewayError("bad_request", "Give enabled and/or deviceId");

        if (deviceId !== undefined) {
            if (!camera().devices.some(d => d.id === deviceId)) throw new GatewayError("bad_request", "deviceId is not one of the cameras from camera.get");
            AudioActions.setVideoDevice(deviceId);
        }
        if (p.enabled !== undefined) {
            const enabled = bool(p, "enabled", false);
            if (enabled) voiceChannel();
            AudioActions.setVideoEnabled(enabled);
            for (let i = 0; i < 20 && camera().enabled !== enabled; i++) await sleep(50);
        }
        return camera();
    },

    /** Whether you are sharing your screen, and who is sharing in your current call. */
    "screenshare.get": () => screenshare(),

    /** Screens and windows that can be shared: `[{ id, name }]`. */
    "screenshare.sources": async () => ({ sources: await sources() }),

    /** Share a screen or window in the current call: `{ sourceId, sound? }`. `sourceId` comes from `screenshare.sources`. */
    "screenshare.start": async (p: Params) => {
        const channel = voiceChannel();
        const sourceId = optStr(p, "sourceId", 200);
        const source = (await sources()).find(s => s.id === sourceId);
        if (!source) throw new GatewayError("bad_request", "sourceId is not one of the sources from screenshare.sources");

        startStream(channel.guild_id ?? null, channel.id, {
            sourceId: source.id,
            sourceName: source.name,
            sound: bool(p, "sound", true),
            audioSourceId: null,
            pid: null,
            previewDisabled: false,
        });
        for (let i = 0; i < 40 && !screenshare().streaming; i++) await sleep(50);
        if (!screenshare().streaming) throw new GatewayError("forbidden", "Discord didn't start the stream: you may lack permission to share here");
        return screenshare();
    },

    "screenshare.stop": async () => {
        const own = ApplicationStreamingStore.getCurrentUserActiveStream();
        if (own) stopStream(streamKey({ ...own, ownerId: own.ownerId ?? UserStore.getCurrentUser().id }));
        for (let i = 0; i < 20 && screenshare().streaming; i++) await sleep(50);
        return screenshare();
    },
};

/** Everyone in the call sees these, so they need the "Allow camera & screenshare" setting. */
// screenshare.sources is here too: it lists your open window titles, so it needs the same opt-in.
export const VIDEO_METHODS = new Set(["camera.set", "screenshare.sources", "screenshare.start", "screenshare.stop"]);
