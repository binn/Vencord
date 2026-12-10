/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — renderer helpers shared by the method files: Discord error mapping,
 * serializers (Discord objects → the protocol's stable JSON shapes) and read markers.
 *
 * Serializers take what Discord hands us (store records or raw REST JSON, which use
 * different casing) and always return the same camelCase shape, so clients never see
 * Discord's internals change underneath them.
 */

import type { PluginNative } from "@utils/types";
import { ChannelStore, FluxDispatcher, GuildStore, RestAPI, UserStore } from "@webpack/common";

import { GatewayError } from "./validate";

export const Native = VencordNative.pluginHelpers.ClientGateway as PluginNative<typeof import("./native")>;

const DISCORD_EPOCH = 1420070400000n;

// Validators and the error type live in validate.ts (no Discord imports, so they're unit-testable).
export type { Params } from "./validate";
export { bool, content, GatewayError, id, ids, int, MAX_CONTENT, oneOf, optStr, reason, str } from "./validate";

/** The channel from Discord's cache, or `not_found`. Channels you can't see aren't cached. */
export function channel(channelId: string) {
    const ch = ChannelStore.getChannel(channelId);
    if (!ch) throw new GatewayError("not_found", `No channel ${channelId} (or it isn't loaded)`);
    return ch;
}

/**
 * Turns a failed Discord REST call into a GatewayError and throws it. Use as
 * `RestAPI.get(...).catch(discordError)`. Captchas and 429s get their own codes so
 * index.ts can report them to the user and remember the cooldown.
 */
export function discordError(e: any): never {
    const status = e?.status;
    const body = e?.body ?? {};
    const msg = body.message ?? e?.message ?? String(e);

    // Discord wants a human check. We never solve or forward captchas: the user does it in Discord.
    if (Array.isArray(body.captcha_key) || body.captcha_sitekey) {
        throw new GatewayError("captcha_required",
            "Discord asked for a captcha. The user must open Discord and complete this action there themselves; then the agent may retry.",
            { service: body.captcha_service ?? null });
    }
    if (status === 429) {
        const retryAfter = Number(body.retry_after ?? e?.headers?.["retry-after"] ?? 5);
        throw new GatewayError("rate_limited", `Discord rate limit: retry in ${retryAfter}s`, { retryAfter, global: !!body.global });
    }
    if (status === 404) throw new GatewayError("not_found", `Discord: ${msg}`);
    if (status === 403) throw new GatewayError("forbidden", `Discord: ${msg}`);
    throw new GatewayError("discord_error", `Discord: ${msg}`);
}

export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ---- serializers -----------------------------------------------------------

export const snowflakeToIso = (sf: string | null | undefined) =>
    sf ? new Date(Number((BigInt(sf) >> 22n) + DISCORD_EPOCH)).toISOString() : null;

export function serializeUser(userId: string) {
    const u: any = UserStore.getUser(userId);
    return { id: userId, username: u?.username ?? null, globalName: u?.globalName ?? null, bot: !!u?.bot };
}

const KINDS: Record<number, string> = { 0: "text", 1: "dm", 2: "voice", 3: "group", 4: "category", 5: "announcement", 10: "thread", 11: "thread", 12: "thread", 13: "stage", 15: "forum", 16: "media" };

/** A channel from ChannelStore (record) as the protocol's Channel shape. */
export function serializeChannel(ch: any) {
    const guildId: string | null = ch.guild_id ?? null;
    const recipients = ch.isPrivate?.() ? (ch.recipients ?? []).map(serializeUser) : undefined;
    const name = ch.name || recipients?.map((r: any) => r.globalName ?? r.username ?? r.id).join(", ") || null;
    return {
        id: ch.id as string,
        kind: KINDS[ch.type] ?? "other",
        type: ch.type as number,
        name,
        guildId,
        guildName: guildId ? GuildStore.getGuild(guildId)?.name ?? null : null,
        parentId: ch.parent_id ?? null,
        recipients,
        lastMessageId: ch.lastMessageId ?? null,
        lastMessageAt: snowflakeToIso(ch.lastMessageId),
    };
}

/** Takes a raw API-shaped message (REST response or gateway MESSAGE_CREATE payload). */
export function serializeMessage(m: any) {
    const selfId = UserStore.getCurrentUser()?.id;
    return {
        id: m.id as string,
        channelId: m.channel_id as string,
        guildId: m.guild_id ?? ChannelStore.getChannel(m.channel_id)?.guild_id ?? null,
        author: {
            id: m.author?.id,
            username: m.author?.username,
            globalName: m.author?.global_name ?? null,
            bot: !!m.author?.bot,
            isSelf: m.author?.id === selfId,
        },
        content: m.content ?? "",
        timestamp: m.timestamp,
        editedAt: m.edited_timestamp ?? null,
        type: m.type,
        replyToMessageId: m.message_reference?.message_id ?? null,
        mentionsSelf: !!m.mentions?.some((u: any) => u.id === selfId),
        mentionEveryone: !!m.mention_everyone,
        attachments: (m.attachments ?? []).map((a: any) => ({ filename: a.filename, url: a.url, contentType: a.content_type ?? null, size: a.size })),
        embeds: (m.embeds ?? []).length,
        stickers: (m.sticker_items ?? []).map((s: any) => s.name),
        reactions: (m.reactions ?? []).map((r: any) => ({ emoji: r.emoji?.id ? `${r.emoji.name}:${r.emoji.id}` : r.emoji?.name, count: r.count, me: !!r.me })),
    };
}

// ---- read markers ----------------------------------------------------------

/**
 * Moves the channel's read marker to `ackId`: everything after it shows as unread.
 * `manual: true` is what Discord's own "Mark Unread" sends; it allows moving backwards.
 */
export async function setReadMarker(channelId: string, ackId: string, mentionCount: number) {
    FluxDispatcher.dispatch({ type: "CHANNEL_ACK", channelId, messageId: ackId, manual: true, newMentionCount: mentionCount } as any);
    await RestAPI.post({
        url: `/channels/${channelId}/messages/${ackId}/ack`,
        body: { manual: true, mention_count: mentionCount },
    }).catch(discordError);
}

/**
 * A thread from raw REST JSON (snake_case) or a ChannelStore record (camelCase metadata).
 * Forum posts are threads too; `tags` are the forum tag ids applied to the post.
 */
export function serializeThread(t: any) {
    const meta = t.thread_metadata ?? t.threadMetadata ?? {};
    return {
        id: t.id as string,
        name: t.name as string,
        kind: t.type === 12 ? "private_thread" : t.type === 10 ? "announcement_thread" : "thread",
        parentId: t.parent_id ?? null,
        guildId: t.guild_id ?? null,
        ownerId: t.owner_id ?? t.ownerId ?? null,
        messageCount: t.message_count ?? t.messageCount ?? null,
        memberCount: t.member_count ?? t.memberCount ?? null,
        archived: !!meta.archived,
        locked: !!meta.locked,
        createdAt: meta.create_timestamp ?? meta.createTimestamp ?? snowflakeToIso(t.id),
        lastMessageAt: snowflakeToIso(t.last_message_id ?? t.lastMessageId),
        tags: t.applied_tags ?? t.appliedTags ?? [],
    };
}
