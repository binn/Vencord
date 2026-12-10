/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — outreach & account actions: friends, blocking, invites, servers, new DMs, profile.
 * All of these sit behind the "Allow outreach" setting (see OUTREACH_METHODS in index.ts).
 * Discord often answers these with a captcha; that surfaces as `captcha_required` for the user.
 */

import { discordError, GatewayError, id, Params, serializeUser, str } from "../util";
import { ChannelStore, RelationshipStore, RestAPI } from "@webpack/common";

const FRIEND = 1, BLOCKED = 2, INCOMING = 3, OUTGOING = 4;

function inviteCode(p: Params) {
    // Accept "abc123", "discord.gg/abc123", "https://discord.com/invite/abc123".
    const code = str(p, "code").trim().replace(/^(https?:\/\/)?(www\.)?(discord\.gg|discord(app)?\.com\/invite)\//i, "").replace(/[/?#].*$/, "");
    if (!/^[A-Za-z0-9-]{2,64}$/.test(code)) throw new GatewayError("bad_request", "code is not an invite code or link");
    return code;
}

function optionalString(p: Params, name: string, max: number): string | undefined {
    const v = p[name];
    if (v === undefined) return undefined;
    if (typeof v !== "string" || v.length > max) throw new GatewayError("bad_request", `${name} must be a string of at most ${max} characters`);
    return v;
}

export const OUTREACH_METHODS = new Set([
    "relationships.sendRequest", "relationships.accept", "relationships.remove", "relationships.block",
    "dms.open", "invites.join", "guilds.leave", "profile.update",
]);

export const socialMethods = {
    "relationships.list": () => {
        const out = { friends: [] as object[], incoming: [] as object[], outgoing: [] as object[], blocked: [] as object[] };
        for (const [userId, type] of RelationshipStore.getMutableRelationships()) {
            const bucket = type === FRIEND ? out.friends : type === INCOMING ? out.incoming : type === OUTGOING ? out.outgoing : type === BLOCKED ? out.blocked : null;
            bucket?.push({
                ...serializeUser(userId),
                since: RelationshipStore.getSince(userId) ?? null,
                nickname: RelationshipStore.getNickname?.(userId) ?? null,
            });
        }
        return out;
    },

    /** Existing DM channel ids for users, from the client's cache only. Never creates or reopens a DM. */
    "dms.lookup": (p: Params) => {
        const ids = p.userIds;
        if (!Array.isArray(ids) || ids.length < 1 || ids.length > 2000 || !ids.every(x => typeof x === "string" && /^\d{17,20}$/.test(x)))
            throw new GatewayError("bad_request", "userIds must be an array of 1–2000 user ids");
        const found: Record<string, string> = {};
        const missing: string[] = [];
        for (const userId of ids as string[]) {
            const ch = ChannelStore.getDMFromUserId(userId);
            if (ch) found[userId] = ch; else missing.push(userId);
        }
        return { found, missing };
    },

    /** All of your Discord user notes, as { userId: note }. One read request to Discord. */
    "notes.list": async () => {
        const res = await RestAPI.get({ url: "/users/@me/notes", retries: 1 }).catch(discordError);
        return { notes: (res.body as Record<string, string>) ?? {} };
    },

    /** Send a friend request by userId or by username. */
    "relationships.sendRequest": async (p: Params) => {
        const userId = id(p, "userId", true);
        if (userId) {
            if (RelationshipStore.isFriend(userId)) return { ok: true, alreadyFriends: true };
            await RestAPI.put({ url: `/users/@me/relationships/${userId}`, body: {} }).catch(discordError);
        } else {
            const username = str(p, "username").trim().toLowerCase();
            await RestAPI.post({ url: "/users/@me/relationships", body: { username, discriminator: null } }).catch(discordError);
        }
        return { ok: true };
    },

    "relationships.accept": async (p: Params) => {
        const userId = id(p, "userId");
        if (RelationshipStore.getRelationshipType(userId) !== INCOMING)
            throw new GatewayError("not_found", `No incoming friend request from ${userId}`);
        await RestAPI.put({ url: `/users/@me/relationships/${userId}`, body: {} }).catch(discordError);
        return { ok: true };
    },

    /** Unfriend, decline an incoming request, cancel an outgoing one, or unblock. */
    "relationships.remove": async (p: Params) => {
        const userId = id(p, "userId");
        if (!RelationshipStore.getRelationshipType(userId)) return { ok: true, hadRelationship: false };
        await RestAPI.del({ url: `/users/@me/relationships/${userId}` }).catch(discordError);
        return { ok: true, hadRelationship: true };
    },

    "relationships.block": async (p: Params) => {
        const userId = id(p, "userId");
        await RestAPI.put({ url: `/users/@me/relationships/${userId}`, body: { type: BLOCKED } }).catch(discordError);
        return { ok: true };
    },

    /** Get or create the DM channel with a user. Existing DMs don't touch Discord's API. */
    "dms.open": async (p: Params) => {
        const userId = id(p, "userId");
        const existing = ChannelStore.getDMFromUserId(userId);
        if (existing) return { channelId: existing, created: false };
        const res = await RestAPI.post({ url: "/users/@me/channels", body: { recipients: [userId] } }).catch(discordError);
        return { channelId: (res.body as any).id, created: true };
    },

    /** Preview an invite without joining. */
    "invites.get": async (p: Params) => {
        const code = inviteCode(p);
        const res = await RestAPI.get({ url: `/invites/${code}`, query: { with_counts: true }, retries: 1 }).catch(discordError);
        const b: any = res.body;
        return {
            code,
            guild: b.guild ? { id: b.guild.id, name: b.guild.name, description: b.guild.description ?? null } : null,
            channel: b.channel ? { id: b.channel.id, name: b.channel.name ?? null, type: b.channel.type } : null,
            inviter: b.inviter ? { id: b.inviter.id, username: b.inviter.username, globalName: b.inviter.global_name ?? null } : null,
            approximateMemberCount: b.approximate_member_count ?? null,
            approximatePresenceCount: b.approximate_presence_count ?? null,
            expiresAt: b.expires_at ?? null,
        };
    },

    "invites.join": async (p: Params) => {
        const code = inviteCode(p);
        const res = await RestAPI.post({ url: `/invites/${code}`, body: {} }).catch(discordError);
        const b: any = res.body;
        return { guildId: b.guild?.id ?? b.guild_id ?? null, channelId: b.channel?.id ?? null, newMember: b.new_member ?? null };
    },

    "guilds.leave": async (p: Params) => {
        const guildId = id(p, "guildId");
        await RestAPI.del({ url: `/users/@me/guilds/${guildId}`, body: { lurking: false } }).catch(discordError);
        return { ok: true };
    },

    /** Display name, bio and pronouns only. Username, email, password and 2FA are out of scope. */
    "profile.update": async (p: Params) => {
        const globalName = optionalString(p, "globalName", 32);
        const bio = optionalString(p, "bio", 190);
        const pronouns = optionalString(p, "pronouns", 40);
        if (globalName === undefined && bio === undefined && pronouns === undefined)
            throw new GatewayError("bad_request", "Give at least one of globalName, bio, pronouns");
        if (globalName !== undefined)
            await RestAPI.patch({ url: "/users/@me", body: { global_name: globalName || null } }).catch(discordError);
        if (bio !== undefined || pronouns !== undefined)
            await RestAPI.patch({ url: "/users/@me/profile", body: { ...(bio !== undefined && { bio }), ...(pronouns !== undefined && { pronouns }) } }).catch(discordError);
        return { ok: true };
    },
};
