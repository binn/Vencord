/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — voice: who is in which voice channel or DM call, and your own voice
 * connection (join, leave, mute, deafen).
 *
 * Everything here goes through the client's own stores and actions, the same as clicking in
 * the UI; nothing is sent to Discord's REST API directly. Joining connects this Discord
 * client, so audio plays through it like any normal join.
 */

import { bool, channel, GatewayError, id, int, oneOf, Params, serializeChannel, serializeUser, sleep } from "../util";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import { ChannelStore, MediaEngineStore, SelectedChannelStore, VoiceStateStore } from "@webpack/common";

const ChannelActions = findByPropsLazy("selectVoiceChannel", "selectChannel");
const RTCConnectionStore = findStoreLazy("RTCConnectionStore");
/** Discord's mute / deafen toggles. Looked up by name; the methods report `unsupported` if Discord renamed them. */
const AudioActions = findByPropsLazy("toggleSelfMute", "toggleSelfDeaf");

function serializeVoiceState(vs: any) {
    return {
        user: serializeUser(vs.userId),
        channelId: vs.channelId ?? null,
        selfMute: !!vs.selfMute,
        selfDeaf: !!vs.selfDeaf,
        serverMute: !!vs.mute,
        serverDeaf: !!vs.deaf,
        streaming: !!vs.selfStream,
        video: !!vs.selfVideo,
        suppressed: !!vs.suppress,
        joinedAt: vs.connectedAt ? new Date(vs.connectedAt * 1000).toISOString() : null,
    };
}

function self() {
    const channelId = SelectedChannelStore.getVoiceChannelId() ?? null;
    return {
        channel: channelId ? serializeChannel(ChannelStore.getChannel(channelId)) : null,
        selfMute: MediaEngineStore.isSelfMute(),
        selfDeaf: MediaEngineStore.isSelfDeaf(),
    };
}

const INPUT_MODES = ["VOICE_ACTIVITY", "PUSH_TO_TALK"] as const;

/** Calls one of Discord's audio setting actions, or reports `unsupported` if Discord renamed it. */
function audioAction(name: string, ...args: unknown[]) {
    if (typeof AudioActions?.[name] !== "function")
        throw new GatewayError("unsupported", `This Discord version doesn't expose ${name}`);
    AudioActions[name](...args);
}

const serializeDevices = (devices: Record<string, any>) =>
    Object.values(devices).filter(d => !d.disabled).map(d => ({ id: d.id, name: d.name }));

function devices() {
    const store: any = MediaEngineStore;
    return {
        input: serializeDevices(store.getInputDevices()),
        output: serializeDevices(store.getOutputDevices()),
        inputDeviceId: store.getInputDeviceId(),
        outputDeviceId: store.getOutputDeviceId(),
        inputVolume: store.getInputVolume(),
        outputVolume: store.getOutputVolume(),
        mode: store.getMode(),
    };
}

function deviceId(p: Params, name: "input" | "output") {
    const wanted = p[name];
    if (!devices()[name].some(d => d.id === wanted)) throw new GatewayError("bad_request", `${name} is not one of the device ids from voice.devices`);
    return wanted as string;
}

function userAudio(userId: string) {
    const store: any = MediaEngineStore;
    return { userId, volume: store.getLocalVolume(userId), muted: store.isLocalMute(userId) };
}

/** Flips a toggle until the store reports `want`, then waits briefly for the store to update. */
async function setToggle(name: "toggleSelfMute" | "toggleSelfDeaf", current: () => boolean, want: boolean) {
    if (typeof AudioActions?.[name] !== "function")
        throw new GatewayError("unsupported", `This Discord version doesn't expose ${name}`);
    if (current() === want) return;
    AudioActions[name]();
    for (let i = 0; i < 20 && current() !== want; i++) await sleep(50);
}

export const voiceMethods = {
    /**
     * Voice states: everyone connected in one voice channel or DM call (`channelId`), or in
     * every voice channel of a server (`guildId`). The client only knows voice states for
     * servers it has loaded.
     */
    "voice.states": (p: Params) => {
        const channelId = id(p, "channelId", true);
        const guildId = id(p, "guildId", true);
        if (!channelId === !guildId) throw new GatewayError("bad_request", "Give exactly one of channelId or guildId");

        if (channelId) {
            const ch = channel(channelId);
            return {
                channel: serializeChannel(ch),
                states: Object.values(VoiceStateStore.getVoiceStatesForChannel(channelId)).map(serializeVoiceState),
            };
        }
        // Group by channel so a client can show "who's in which room".
        const byChannel = new Map<string, any[]>();
        for (const vs of Object.values(VoiceStateStore.getVoiceStates(guildId!))) {
            if (!vs.channelId) continue;
            if (!byChannel.has(vs.channelId)) byChannel.set(vs.channelId, []);
            byChannel.get(vs.channelId)!.push(serializeVoiceState(vs));
        }
        return {
            guildId,
            channels: [...byChannel].map(([cid, states]) => ({
                channel: serializeChannel(ChannelStore.getChannel(cid) ?? { id: cid }),
                states,
            })),
        };
    },

    /** Where one user is connected, if anywhere you can see. */
    "voice.userState": (p: Params) => {
        const userId = id(p, "userId");
        const vs = VoiceStateStore.getVoiceStateForUser(userId);
        return { userId, state: vs ? serializeVoiceState(vs) : null };
    },

    /** Your own voice connection: channel (or null), mute and deafen. */
    "voice.self": () => self(),

    /** Join a voice channel or start/join a DM call. Leaves any current voice channel first. */
    "voice.join": async (p: Params) => {
        const channelId = id(p, "channelId");
        const ch: any = channel(channelId);
        if (![1, 2, 3, 13].includes(ch.type)) throw new GatewayError("bad_request", "channelId is not a voice, stage or DM channel");
        ChannelActions.selectVoiceChannel(channelId);
        for (let i = 0; i < 40 && SelectedChannelStore.getVoiceChannelId() !== channelId; i++) await sleep(50);
        if (SelectedChannelStore.getVoiceChannelId() !== channelId)
            throw new GatewayError("forbidden", "Discord didn't connect: the channel may be full, or you lack Connect permission");
        return self();
    },

    "voice.leave": async () => {
        ChannelActions.selectVoiceChannel(null);
        for (let i = 0; i < 20 && SelectedChannelStore.getVoiceChannelId(); i++) await sleep(50);
        return self();
    },

    /** Set (not toggle) self-mute and/or self-deafen: `{ mute?, deaf? }`. */
    "voice.setSelf": async (p: Params) => {
        if (p.mute === undefined && p.deaf === undefined) throw new GatewayError("bad_request", "Give mute and/or deaf");
        if (p.deaf !== undefined) await setToggle("toggleSelfDeaf", () => MediaEngineStore.isSelfDeaf(), bool(p, "deaf", false));
        if (p.mute !== undefined) await setToggle("toggleSelfMute", () => MediaEngineStore.isSelfMute(), bool(p, "mute", false));
        return self();
    },

    /**
     * The live voice connection: state, server, ping, packet loss, and the negotiated codecs and
     * voice bitrate. Everything is null / empty while you're not connected.
     */
    "voice.connection": () => {
        const connection: any = [...((MediaEngineStore as any).getMediaEngine()?.connections ?? [])].find((c: any) => c.context === "default");
        return {
            state: RTCConnectionStore.getState(),
            channelId: RTCConnectionStore.getChannelId() ?? null,
            guildId: RTCConnectionStore.getGuildId() ?? null,
            hostname: RTCConnectionStore.getHostname() ?? null,
            averagePing: RTCConnectionStore.getAveragePing() ?? null,
            lastPing: RTCConnectionStore.getLastPing() ?? null,
            outboundLossRate: RTCConnectionStore.getOutboundLossRate() ?? null,
            voiceBitrate: connection?.voiceBitrate ?? null,
            codecs: (connection?.codecs ?? []).map((c: any) => ({ type: c.type, name: c.name, priority: c.priority })),
        };
    },

    /** Microphones and speakers, which ones are selected, the volumes, and the input mode. */
    "voice.devices": () => devices(),

    /** Pick the microphone and/or speaker by id from `voice.devices`: `{ input?, output? }`. */
    "voice.setDevice": (p: Params) => {
        if (p.input === undefined && p.output === undefined) throw new GatewayError("bad_request", "Give input and/or output");
        if (p.input !== undefined) audioAction("setInputDevice", deviceId(p, "input"));
        if (p.output !== undefined) audioAction("setOutputDevice", deviceId(p, "output"));
        return devices();
    },

    /** Microphone volume (0-100) and/or speaker volume (0-200): `{ input?, output? }`. */
    "voice.setVolume": (p: Params) => {
        if (p.input === undefined && p.output === undefined) throw new GatewayError("bad_request", "Give input and/or output");
        if (p.input !== undefined) audioAction("setInputVolume", int(p, "input", 0, 100, 100));
        if (p.output !== undefined) audioAction("setOutputVolume", int(p, "output", 0, 200, 100));
        return devices();
    },

    /** Switch between voice activity and push to talk: `{ mode }`. */
    "voice.setMode": (p: Params) => {
        audioAction("setMode", oneOf(p, "mode", INPUT_MODES, "VOICE_ACTIVITY"));
        return devices();
    },

    /** How loud one person is for you (0-200) and whether you muted them. Only changes what you hear. */
    "voice.userAudio": (p: Params) => userAudio(id(p, "userId")),

    /** Set one person's volume for you (0-200) and/or mute them for you: `{ userId, volume?, mute? }`. */
    "voice.setUserAudio": async (p: Params) => {
        const userId = id(p, "userId");
        if (p.volume === undefined && p.mute === undefined) throw new GatewayError("bad_request", "Give volume and/or mute");
        if (p.volume !== undefined) audioAction("setLocalVolume", userId, int(p, "volume", 0, 200, 100));
        if (p.mute !== undefined && bool(p, "mute", false) !== userAudio(userId).muted) audioAction("toggleLocalMute", userId);
        await sleep(50);
        return userAudio(userId);
    },
};

/**
 * Methods that can put your mic into a call: joining, unmuting, switching the input device or mode,
 * or raising the input volume. They need the "Allow voice" setting. voice.leave and
 * voice.setUserAudio (only what you hear) stay available so a program can always get you out.
 */
export const VOICE_CONTROL_METHODS = new Set([
    "voice.join", "voice.setSelf", "voice.setDevice", "voice.setVolume", "voice.setMode",
]);

export const VOICE_WRITE_METHODS = new Set([
    "voice.join", "voice.leave", "voice.setSelf",
    "voice.setDevice", "voice.setVolume", "voice.setMode", "voice.setUserAudio",
]);
