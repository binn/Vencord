/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — the local cache (renderer side).
 *
 * A Flux interceptor sees every action before Discord's stores do. Each one becomes a line in
 * the event log, and message events are also sent as rows for the search index. Batches go to
 * the main process once a second; cacheStore.ts writes them.
 */

import { Logger } from "@utils/Logger";
import { FluxDispatcher } from "@webpack/common";

import type { CachedMessage, CachedVoiceEvent } from "./cacheStore";
import { serializeAction } from "./serialize";
import { Native } from "./util";

const logger = new Logger("ClientGateway/cache");

const FLUSH_INTERVAL_MS = 1000;
const FLUSH_AT_LENGTH = 1_000_000;

let ignoredTypes = new Set<string>();
let lines: string[] = [];
let bufferedLength = 0;
let messages: CachedMessage[] = [];
let deletedIds: string[] = [];
let voiceEvents: CachedVoiceEvent[] = [];

interface VoiceFlags { selfMute: boolean; selfDeaf: boolean; mute: boolean; deaf: boolean; selfStream: boolean; selfVideo: boolean; }

// The last known flags per user, to tell what changed in a voice state update
const voiceFlags = new Map<string, VoiceFlags>();

// [flag, event type when it turns on, event type when it turns off]
const FLAG_EVENTS = [
    ["selfMute", "mute", "unmute"],
    ["selfDeaf", "deafen", "undeafen"],
    ["mute", "server_mute", "server_unmute"],
    ["deaf", "server_deafen", "server_undeafen"],
    ["selfStream", "stream_start", "stream_stop"],
    ["selfVideo", "video_on", "video_off"],
] as const;
let flushInterval: ReturnType<typeof setInterval> | undefined;

function collectMessage(message: any, fallbackChannelId?: string, fallbackGuildId?: string) {
    // Edits arrive as partial messages. Without content there is nothing to index
    if (!message?.id || typeof message.content !== "string" || !message.author) return;

    messages.push({
        id: message.id,
        channelId: message.channel_id ?? fallbackChannelId ?? null,
        guildId: message.guild_id ?? fallbackGuildId ?? null,
        authorId: message.author.id ?? null,
        authorName: message.author.global_name ?? message.author.globalName ?? message.author.username ?? null,
        timestamp: typeof message.timestamp === "string" ? message.timestamp : null,
        content: message.content
    });
}

function collectMessages(action: any) {
    switch (action.type) {
        case "MESSAGE_CREATE":
            // The optimistic copy of your own send is replaced by the real one right after
            if (!action.optimistic) collectMessage(action.message, action.channelId, action.guildId);
            break;
        case "MESSAGE_UPDATE":
            collectMessage(action.message, action.channelId, action.guildId);
            break;
        case "LOAD_MESSAGES_SUCCESS":
            for (const message of action.messages ?? []) collectMessage(message, action.channelId);
            break;
        case "MESSAGE_DELETE":
            if (action.id) deletedIds.push(action.id);
            break;
        case "MESSAGE_DELETE_BULK":
            deletedIds.push(...(action.ids ?? []));
            break;
    }
}

function voiceEvent(type: string, userId: string | null, channelId: string | null, guildId: string | null, data?: Record<string, unknown>) {
    voiceEvents.push({ t: Date.now(), type, userId, channelId, guildId: guildId ?? null, data });
}

/**
 * Turns call and voice actions into one row per thing that happened: who joined, left or moved,
 * who muted, deafened, started streaming or turned a camera on, who spoke, and DM calls starting
 * and ending. The raw actions are in the event log either way; these rows make them queryable.
 */
function collectVoiceEvents(action: any) {
    switch (action.type) {
        case "VOICE_STATE_UPDATES":
            for (const vs of action.voiceStates ?? []) {
                const { userId, channelId = null, oldChannelId = null, guildId = null } = vs;
                if (!userId) continue;

                if (channelId !== oldChannelId) {
                    if (!oldChannelId) voiceEvent("join", userId, channelId, guildId);
                    else if (!channelId) voiceEvent("leave", userId, oldChannelId, guildId);
                    else voiceEvent("move", userId, channelId, guildId, { from: oldChannelId });
                }

                const flags: VoiceFlags = { selfMute: !!vs.selfMute, selfDeaf: !!vs.selfDeaf, mute: !!vs.mute, deaf: !!vs.deaf, selfStream: !!vs.selfStream, selfVideo: !!vs.selfVideo };
                const previous = voiceFlags.get(userId);
                // Only a change counts. Someone who joins already muted is not a "mute" event
                if (previous && channelId && channelId === oldChannelId) {
                    for (const [flag, on, off] of FLAG_EVENTS)
                        if (flags[flag] !== previous[flag]) voiceEvent(flags[flag] ? on : off, userId, channelId, guildId);
                }
                if (channelId) voiceFlags.set(userId, flags);
                else voiceFlags.delete(userId);
            }
            break;
        case "SPEAKING":
            if (action.context === "default" && action.userId)
                voiceEvent(action.speakingFlags ? "speaking_start" : "speaking_stop", action.userId, action.channelId ?? null, null);
            break;
        case "CALL_CREATE":
            voiceEvent("call_start", null, action.channelId ?? null, null, { ringing: action.ringing ?? [] });
            break;
        case "CALL_DELETE":
            voiceEvent("call_end", null, action.channelId ?? null, null);
            break;
    }
}

function flush() {
    if (!lines.length && !messages.length && !deletedIds.length && !voiceEvents.length) return;

    Native.cacheAppend(lines.length ? lines.join("\n") + "\n" : "", messages, deletedIds, voiceEvents)
        .catch(e => logger.error("Failed to write the cache", e));
    lines = [];
    bufferedLength = 0;
    messages = [];
    deletedIds = [];
    voiceEvents = [];
}

// Runs inside Discord's dispatch, so it must never throw and never swallow the action
function interceptor(action: { type: string; }) {
    try {
        collectMessages(action);
        collectVoiceEvents(action);
        if (ignoredTypes.has(action.type)) return false;

        // Null means the action was too large to be data. Its type is still logged
        const json = serializeAction(action) ?? JSON.stringify({ type: action.type, truncated: true });

        lines.push(`{"t":${Date.now()},"a":${json}}`);
        bufferedLength += json.length;
        if (bufferedLength > FLUSH_AT_LENGTH) flush();
    } catch (e) {
        logger.error("Failed to cache", action?.type, e);
    }
    return false;
}

export function setIgnoredTypes(list: string) {
    ignoredTypes = new Set(list.split(",").map(type => type.trim()));
}

export function startCache(ignored: string) {
    if (flushInterval) return;
    setIgnoredTypes(ignored);
    (FluxDispatcher as any).addInterceptor(interceptor);
    flushInterval = setInterval(flush, FLUSH_INTERVAL_MS);
}

export function stopCache() {
    if (!flushInterval) return;
    const interceptors: Function[] = (FluxDispatcher as any)._interceptors;
    const index = interceptors.indexOf(interceptor);
    if (index !== -1) interceptors.splice(index, 1);

    clearInterval(flushInterval);
    flushInterval = undefined;
    flush();
    Native.cacheClose();
}
