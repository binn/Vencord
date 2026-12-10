/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — the local cache: messages this client has seen, answered from disk.
 *
 * Nothing here sends a request to Discord, so these calls are never rate limited and work for
 * channels you have since left. The cache only holds what the client received while the plugin
 * was running, so a missing message means "not seen", not "doesn't exist".
 */

import { GatewayError, id, int, Native, optStr, Params } from "../util";

function time(p: Params, name: string) {
    const value = optStr(p, name, 40);
    if (value === undefined) return undefined;
    const ms = Date.parse(value);
    if (Number.isNaN(ms)) throw new GatewayError("bad_request", `${name} must be an ISO timestamp`);
    return ms;
}

/** `types` as an array, or as a comma-separated string from a query. */
function types(p: Params) {
    const list = typeof p.types === "string" ? p.types.split(",") : p.types;
    if (list === undefined) return undefined;
    if (!Array.isArray(list) || list.length > 30 || !list.every(t => typeof t === "string" && /^[a-z_]{1,30}$/.test(t)))
        throw new GatewayError("bad_request", "types must be a list of event type names");
    return list as string[];
}

async function query(p: Params, text: string | undefined) {
    const res = await Native.cacheQuery({
        query: text,
        channelId: id(p, "channelId", true),
        authorId: id(p, "authorId", true),
        before: optStr(p, "before", 40),
        limit: int(p, "limit", 1, 500, 50),
    });
    if ("error" in res) throw new GatewayError(text ? "bad_request" : "unsupported", res.error);
    return res;
}

export const cacheMethods = {
    /** Where the cache is, how it is compressed, and how many messages are indexed. */
    "cache.status": () => Native.cacheStatus(),

    /**
     * Full-text search over cached messages, newest first: `{ query, channelId?, authorId?, before?, limit? }`.
     * `query` uses SQLite FTS5 syntax: words, "exact phrases", prefix*, a OR b, NOT c.
     */
    "cache.search": (p: Params) => {
        const text = optStr(p, "query", 500);
        if (!text) throw new GatewayError("bad_request", "Give a query");
        return query(p, text);
    },

    /**
     * Call and voice history, newest first: `{ channelId?, guildId?, userId?, types?, after?, before?, limit? }`.
     * Types: join, leave, move, mute, unmute, deafen, undeafen, server_mute, server_unmute, server_deafen,
     * server_undeafen, stream_start, stream_stop, video_on, video_off, speaking_start, speaking_stop,
     * call_start, call_end.
     */
    "cache.voiceEvents": async (p: Params) => {
        const res = await Native.cacheQueryVoice({
            channelId: id(p, "channelId", true),
            guildId: id(p, "guildId", true),
            userId: id(p, "userId", true),
            types: types(p),
            after: time(p, "after"),
            before: time(p, "before"),
            limit: int(p, "limit", 1, 1000, 100),
        });
        if ("error" in res) throw new GatewayError("unsupported", res.error);
        return res;
    },

    /** Cached messages, newest first: `{ channelId?, authorId?, before? (ISO timestamp), limit? }`. */
    "cache.messages": (p: Params) => {
        if (!p.channelId && !p.authorId) throw new GatewayError("bad_request", "Give channelId and/or authorId");
        return query(p, undefined);
    },
};
