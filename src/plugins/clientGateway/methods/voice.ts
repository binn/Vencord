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

import { bool, channel, GatewayError, id, Params, serializeChannel, serializeUser, sleep } from "@plugins/clientGateway/util";
import { findByPropsLazy } from "@webpack";
import { ChannelStore, MediaEngineStore, SelectedChannelStore, VoiceStateStore } from "@webpack/common";

const ChannelActions = findByPropsLazy("selectVoiceChannel", "selectChannel");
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
};

export const VOICE_WRITE_METHODS = new Set(["voice.join", "voice.leave", "voice.setSelf"]);
