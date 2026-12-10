/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — moderation: kick, ban, timeout, roles, nicknames, channel settings.
 *
 * All of these are off unless the user turns on "Allow moderation" in the plugin settings
 * (index.ts enforces that via MODERATION_METHODS), and the spam guard limits how many run
 * per minute. Each one checks your permission in the client first, so an agent gets a clear
 * `forbidden` without a wasted request; Discord still has the final say (role hierarchy etc.).
 *
 * `reason` is written to the server's audit log, like the reason box in Discord's own dialogs.
 */

import { bool, channel, discordError, GatewayError, id, int, optStr, Params, reason } from "../util";
import { GuildStore, PermissionsBits, PermissionStore, RestAPI, UserStore } from "@webpack/common";

const MAX_TIMEOUT_MINUTES = 28 * 24 * 60; // Discord's limit: 28 days

/** Request options with the audit-log reason header, when a reason was given. */
function withReason(p: Params, req: { url: string; body?: Record<string, unknown>; }) {
    const r = reason(p);
    return r ? { ...req, headers: { "X-Audit-Log-Reason": encodeURIComponent(r) } } : req;
}

function guildWith(guildId: string, perm: keyof typeof PermissionsBits, what: string) {
    const guild = GuildStore.getGuild(guildId);
    if (!guild) throw new GatewayError("not_found", `No server ${guildId} (or it isn't loaded)`);
    if (!PermissionStore.can(PermissionsBits[perm] as bigint, guild))
        throw new GatewayError("forbidden", `You don't have ${what} in ${guild.name}`);
    return guild;
}

/** Refuses to act on yourself or the server owner: almost always a mistake, and Discord refuses the owner anyway. */
function target(p: Params, guild: { ownerId: string; }) {
    const userId = id(p, "userId");
    if (userId === UserStore.getCurrentUser()?.id) throw new GatewayError("bad_request", "Refusing to moderate yourself");
    if (userId === guild.ownerId) throw new GatewayError("forbidden", "The server owner can't be moderated");
    return userId;
}

export const moderationMethods = {
    "members.kick": async (p: Params) => {
        const guildId = id(p, "guildId");
        const userId = target(p, guildWith(guildId, "KICK_MEMBERS", "Kick Members"));
        await RestAPI.del(withReason(p, { url: `/guilds/${guildId}/members/${userId}` }) as any).catch(discordError);
        return { ok: true };
    },

    /** Ban, optionally deleting up to 7 days of their messages (`deleteMessageSeconds`). */
    "members.ban": async (p: Params) => {
        const guildId = id(p, "guildId");
        const userId = target(p, guildWith(guildId, "BAN_MEMBERS", "Ban Members"));
        const deleteSeconds = int(p, "deleteMessageSeconds", 0, 604800, 0);
        await RestAPI.put(withReason(p, { url: `/guilds/${guildId}/bans/${userId}`, body: { delete_message_seconds: deleteSeconds } }) as any).catch(discordError);
        return { ok: true };
    },

    "members.unban": async (p: Params) => {
        const guildId = id(p, "guildId");
        guildWith(guildId, "BAN_MEMBERS", "Ban Members");
        await RestAPI.del(withReason(p, { url: `/guilds/${guildId}/bans/${id(p, "userId")}` }) as any).catch(discordError);
        return { ok: true };
    },

    /** Time out for `minutes` (max 28 days), or `minutes: 0` to remove a timeout. */
    "members.timeout": async (p: Params) => {
        const guildId = id(p, "guildId");
        const userId = target(p, guildWith(guildId, "MODERATE_MEMBERS", "Timeout Members"));
        const minutes = int(p, "minutes", 0, MAX_TIMEOUT_MINUTES, -1);
        if (minutes < 0) throw new GatewayError("bad_request", "minutes is required (0 removes the timeout)");
        const until = minutes ? new Date(Date.now() + minutes * 60_000).toISOString() : null;
        await RestAPI.patch(withReason(p, { url: `/guilds/${guildId}/members/${userId}`, body: { communication_disabled_until: until } }) as any).catch(discordError);
        return { ok: true, until };
    },

    "roles.add": async (p: Params) => {
        const guildId = id(p, "guildId");
        const userId = id(p, "userId");
        if (userId === UserStore.getCurrentUser()?.id) throw new GatewayError("bad_request", "Refusing to change your own roles");
        guildWith(guildId, "MANAGE_ROLES", "Manage Roles");
        await RestAPI.put(withReason(p, { url: `/guilds/${guildId}/members/${userId}/roles/${id(p, "roleId")}` }) as any).catch(discordError);
        return { ok: true };
    },

    "roles.remove": async (p: Params) => {
        const guildId = id(p, "guildId");
        const userId = id(p, "userId");
        if (userId === UserStore.getCurrentUser()?.id) throw new GatewayError("bad_request", "Refusing to change your own roles");
        guildWith(guildId, "MANAGE_ROLES", "Manage Roles");
        await RestAPI.del(withReason(p, { url: `/guilds/${guildId}/members/${userId}/roles/${id(p, "roleId")}` }) as any).catch(discordError);
        return { ok: true };
    },

    /**
     * Set a nickname. Without `userId` it sets your own (needs Change Nickname);
     * with one, someone else's (needs Manage Nicknames). Empty string clears it.
     */
    "members.setNick": async (p: Params) => {
        const guildId = id(p, "guildId");
        const userId = id(p, "userId", true);
        const nick = optStr(p, "nick", 32);
        if (nick === undefined) throw new GatewayError("bad_request", "nick is required (\"\" clears it)");
        const self = !userId || userId === UserStore.getCurrentUser()?.id;
        guildWith(guildId, self ? "CHANGE_NICKNAME" : "MANAGE_NICKNAMES", self ? "Change Nickname" : "Manage Nicknames");
        const url = self ? `/guilds/${guildId}/members/@me` : `/guilds/${guildId}/members/${userId}`;
        await RestAPI.patch(withReason(p, { url, body: { nick: nick || null } }) as any).catch(discordError);
        return { ok: true };
    },

    /** Edit a channel: `{ name?, topic?, slowmodeSeconds?, nsfw? }`. Needs Manage Channels. */
    "channels.edit": async (p: Params) => {
        const channelId = id(p, "channelId");
        const ch: any = channel(channelId);
        if (!ch.guild_id) throw new GatewayError("bad_request", "Only server channels can be edited");
        if (!PermissionStore.can(PermissionsBits.MANAGE_CHANNELS, ch))
            throw new GatewayError("forbidden", "You don't have Manage Channels for this channel");

        const body: Record<string, unknown> = {};
        const name = optStr(p, "name", 100);
        const topic = optStr(p, "topic", 1024);
        if (name !== undefined) body.name = name;
        if (topic !== undefined) body.topic = topic;
        if (p.slowmodeSeconds !== undefined) body.rate_limit_per_user = int(p, "slowmodeSeconds", 0, 21600, 0);
        if (p.nsfw !== undefined) body.nsfw = bool(p, "nsfw", false);
        if (!Object.keys(body).length) throw new GatewayError("bad_request", "Give at least one of name, topic, slowmodeSeconds, nsfw");

        const res: any = await RestAPI.patch(withReason(p, { url: `/channels/${channelId}`, body }) as any).catch(discordError);
        // The REST reply is the updated channel; the store catches up a moment later.
        return { ok: true, channel: { id: channelId, name: res.body?.name ?? null, topic: res.body?.topic ?? null, slowmodeSeconds: res.body?.rate_limit_per_user ?? 0, nsfw: !!res.body?.nsfw } };
    },
};

/** Gated behind the "Allow moderation" setting, and counted by the spam guard's moderation rule. */
export const MODERATION_METHODS = new Set(Object.keys(moderationMethods));
