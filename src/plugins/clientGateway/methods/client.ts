/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — client-level methods: identity, guilds, channels, users, DMs, drafts, navigation.
 */

import { bool, channel, content, discordError, GatewayError, id, int, Params, serializeChannel, serializeUser } from "@plugins/clientGateway/util";
import { findByPropsLazy } from "@webpack";
import {
    ChannelStore, ComponentDispatch, DraftType, GuildChannelStore, GuildMemberCountStore, GuildMemberStore,
    GuildRoleStore, GuildStore, NavigationRouter, PresenceStore, ReadStateStore, SelectedChannelStore,
    UserGuildSettingsStore, UserStore, UserUtils
} from "@webpack/common";

const DraftActions = findByPropsLazy("saveDraft", "clearDraft");

export const clientMethods = {
    "users.get": async (p: Params) => {
        const userId = id(p, "userId");
        await UserUtils.getUser(userId).catch(discordError);
        return serializeUser(userId);
    },

    "guilds.list": () => ({
        guilds: Object.values(GuildStore.getGuilds())
            .map((g: any) => ({ id: g.id, name: g.name, ownerId: g.ownerId ?? null }))
            .sort((a, b) => a.name.localeCompare(b.name)),
    }),

    "guilds.get": (p: Params) => {
        const guildId = id(p, "guildId");
        const g: any = GuildStore.getGuild(guildId);
        if (!g) throw new GatewayError("not_found", `Not in guild ${guildId}`);
        const me = GuildMemberStore.getSelfMember?.(guildId) ?? null;
        return {
            id: g.id,
            name: g.name,
            description: g.description ?? null,
            ownerId: g.ownerId ?? null,
            memberCount: GuildMemberCountStore.getMemberCount(guildId) ?? null,
            loadedMemberCount: GuildMemberStore.getMemberIds(guildId).length,
            joinedAt: g.joinedAt ? new Date(g.joinedAt).toISOString() : null,
            muted: UserGuildSettingsStore.isMuted(guildId),
            myNick: (me as any)?.nick ?? null,
            myRoles: (me as any)?.roles ?? [],
            roles: Object.values(GuildRoleStore.getRolesSnapshot?.(guildId) ?? {}).map((r: any) => ({ id: r.id, name: r.name, color: r.colorString ?? null })),
        };
    },

    /**
     * Members the client has loaded for a guild (not necessarily all of them; Discord loads lazily),
     * optionally filtered by name and joined with their presence.
     */
    "members.list": (p: Params) => {
        const guildId = id(p, "guildId");
        const limit = int(p, "limit", 1, 1000, 100);
        const query = typeof p.query === "string" ? p.query.toLowerCase() : null;
        const out: object[] = [];
        for (const m of GuildMemberStore.getMembers(guildId) as any[]) {
            const user = serializeUser(m.userId);
            if (query && ![m.nick, user.username, user.globalName].some(s => s?.toLowerCase().includes(query))) continue;
            out.push({ ...user, nick: m.nick ?? null, roles: m.roles ?? [], joinedAt: m.joinedAt ?? null, status: PresenceStore.getStatus(m.userId, guildId) ?? "offline" });
            if (out.length >= limit) break;
        }
        return { members: out, loaded: GuildMemberStore.getMemberIds(guildId).length, total: GuildMemberCountStore.getMemberCount(guildId) ?? null };
    },

    "channels.list": (p: Params) => {
        const guildId = id(p, "guildId");
        if (!GuildStore.getGuild(guildId)) throw new GatewayError("not_found", `Not in guild ${guildId}`);
        const groups: any = GuildChannelStore.getChannels(guildId);
        const all = [...(groups.SELECTABLE ?? []), ...(groups.VOCAL ?? [])].map((c: any) => c.channel);
        return { channels: all.map(serializeChannel) };
    },

    "channels.get": (p: Params) => {
        const ch: any = channel(id(p, "channelId"));
        return {
            ...serializeChannel(ch),
            topic: ch.topic ?? null,
            unreadCount: ReadStateStore.getUnreadCount(ch.id),
            mentionCount: ReadStateStore.getMentionCount(ch.id),
            ackMessageId: ReadStateStore.ackMessageId(ch.id),
        };
    },

    "dms.list": (p: Params) => {
        const limit = int(p, "limit", 1, 200, 25);
        const unreadOnly = bool(p, "unreadOnly", false);
        const dms: object[] = [];
        for (const ch of ChannelStore.getSortedPrivateChannels()) {
            if (unreadOnly && !ReadStateStore.hasUnread(ch.id)) continue;
            dms.push({
                ...serializeChannel(ch),
                unreadCount: ReadStateStore.getUnreadCount(ch.id),
                mentionCount: ReadStateStore.getMentionCount(ch.id),
            });
            if (dms.length >= limit) break;
        }
        return { dms };
    },

    "drafts.set": (p: Params) => {
        const channelId = id(p, "channelId");
        const text = content(p);
        const open = bool(p, "open", true);
        const ch: any = channel(channelId);

        DraftActions.saveDraft(channelId, text, DraftType.ChannelMessage);
        if (SelectedChannelStore.getChannelId() === channelId) {
            // The visible text box doesn't re-read the draft store; replace its text directly.
            ComponentDispatch.dispatchToLastSubscribed("CLEAR_TEXT");
            ComponentDispatch.dispatchToLastSubscribed("INSERT_TEXT", { rawText: text, plainText: text });
        } else if (open) {
            NavigationRouter.transitionTo(`/channels/${ch.guild_id ?? "@me"}/${channelId}`);
        }
        return { ok: true };
    },

    "navigation.open": (p: Params) => {
        const channelId = id(p, "channelId", true);
        const messageId = id(p, "messageId", true);
        let guildId = id(p, "guildId", true);
        if (!channelId && !guildId) throw new GatewayError("bad_request", "Give channelId or guildId");
        if (messageId && !channelId) throw new GatewayError("bad_request", "messageId needs channelId");
        if (channelId) guildId = (channel(channelId) as any).guild_id ?? "@me";
        NavigationRouter.transitionTo(["/channels", guildId, channelId, messageId].filter(Boolean).join("/"));
        return { ok: true };
    },
};

export function selfInfo() {
    return serializeUser(UserStore.getCurrentUser().id);
}
