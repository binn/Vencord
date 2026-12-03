/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — unread & inbox methods: what's unread, the unread messages themselves,
 * the Mentions inbox, and moving read markers.
 */

import { bool, channel, discordError, id, int, Params, serializeChannel, serializeMessage, setReadMarker } from "@plugins/clientGateway/util";
import { ChannelStore, PermissionsBits, PermissionStore, ReadStateStore, RestAPI, UserGuildSettingsStore } from "@webpack/common";

import { fetchMessages } from "./messages";

function isMuted(ch: any) {
    const guildId = ch.guild_id ?? null;
    return guildId
        ? UserGuildSettingsStore.isGuildOrCategoryOrChannelMuted(guildId, ch.id)
        : UserGuildSettingsStore.isChannelMuted(null, ch.id);
}

function canView(ch: any) {
    return ch.isPrivate?.() || PermissionStore.can(PermissionsBits.VIEW_CHANNEL, ch);
}

export const inboxMethods = {
    /** Every channel with unread messages, newest activity first. */
    "unreads.list": (p: Params) => {
        const limit = int(p, "limit", 1, 500, 50);
        const includeMuted = bool(p, "includeMuted", false);
        const guildId = id(p, "guildId", true);
        const dmsOnly = bool(p, "dmsOnly", false);
        const mentionsOnly = bool(p, "mentionsOnly", false);

        const rows: any[] = [];
        for (const state of ReadStateStore.getAllReadStates(true)) {
            if (state.type) continue; // 0/undefined = channel; others are guild events, notification center, …
            const ch: any = ChannelStore.getChannel(state.channelId);
            if (!ch || !canView(ch) || !ReadStateStore.hasUnread(ch.id)) continue;
            if (guildId && ch.guild_id !== guildId) continue;
            if (dmsOnly && !ch.isPrivate()) continue;
            const mentionCount = ReadStateStore.getMentionCount(ch.id);
            if (mentionsOnly && !mentionCount) continue;
            const muted = isMuted(ch);
            if (muted && !includeMuted && mentionCount === 0) continue;
            rows.push({
                ...serializeChannel(ch),
                lastMessageId: ReadStateStore.lastMessageId(ch.id) ?? ch.lastMessageId ?? null,
                unreadCount: ReadStateStore.getUnreadCount(ch.id),
                unreadCountEstimated: ReadStateStore.isEstimated(ch.id),
                mentionCount,
                muted,
                ackMessageId: ReadStateStore.ackMessageId(ch.id),
                oldestUnreadMessageId: ReadStateStore.getOldestUnreadMessageId(ch.id),
            });
        }
        rows.sort((a, b) => (BigInt(b.lastMessageId ?? 0) > BigInt(a.lastMessageId ?? 0) ? 1 : -1));
        return { channels: rows.slice(0, limit), total: rows.length };
    },

    /** The unread messages in one channel (oldest first), without marking them read. */
    "unreads.messages": async (p: Params) => {
        const channelId = id(p, "channelId");
        const limit = int(p, "limit", 1, 100, 50);
        channel(channelId);
        const ackId = ReadStateStore.ackMessageId(channelId);
        if (!ReadStateStore.hasUnread(channelId)) return { channelId, messages: [], hasMore: false };
        const messages = await fetchMessages(channelId, ackId ? { limit, after: ackId } : { limit });
        return { channelId, messages, hasMore: messages.length === limit };
    },

    /** Discord's Inbox → Mentions tab. */
    "inbox.mentions": async (p: Params) => {
        const limit = int(p, "limit", 1, 100, 25);
        const before = id(p, "before", true);
        const guildId = id(p, "guildId", true);
        const query: Record<string, string | number | boolean> = {
            limit,
            roles: bool(p, "roles", true),
            everyone: bool(p, "everyone", true),
        };
        if (before) query.before = before;
        if (guildId) query.guild_id = guildId;
        const res = await RestAPI.get({ url: "/users/@me/mentions", query, retries: 1 }).catch(discordError);
        return { messages: (res.body as any[]).map(serializeMessage) };
    },

    /** Mark read up to messageId (default: the latest message). */
    "readState.markRead": async (p: Params) => {
        const channelId = id(p, "channelId");
        channel(channelId);
        const messageId = id(p, "messageId", true) ?? ReadStateStore.lastMessageId(channelId);
        if (!messageId) return { ok: true };
        await setReadMarker(channelId, messageId, 0);
        return { ok: true };
    },

    /** Like Discord's "Mark Unread": messageId and everything after it become unread. */
    "readState.markUnread": async (p: Params) => {
        const channelId = id(p, "channelId");
        const messageId = id(p, "messageId");
        const mentionCount = int(p, "mentionCount", 0, 1000, 0);
        channel(channelId);
        await setReadMarker(channelId, (BigInt(messageId) - 1n).toString(), mentionCount);
        return { ok: true };
    },
};
