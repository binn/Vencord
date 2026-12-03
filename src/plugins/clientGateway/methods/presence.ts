/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — presence: who's online and doing what, game search, and your own status.
 *
 * The client only knows presences for friends and for guild members it has loaded (member
 * lists you've opened, people who've chatted recently, small guilds). Results reflect that.
 */

import { getUserSettingLazy } from "@api/UserSettings";
import { GatewayError, id, int, Params, serializeUser } from "@plugins/clientGateway/util";
import { GuildMemberStore, PresenceStore, RelationshipStore } from "@webpack/common";

const StatusSetting = getUserSettingLazy<string>("status", "status")!;
const CustomStatusSetting = getUserSettingLazy<any>("status", "customStatus")!;

const ACTIVITY_TYPES = ["playing", "streaming", "listening", "watching", "custom", "competing"];
const STATUSES = ["online", "idle", "dnd", "offline", "invisible"];

export function serializeActivity(a: any) {
    return {
        type: ACTIVITY_TYPES[a.type] ?? "other",
        name: a.name,
        applicationId: a.application_id ?? null,
        details: a.details ?? null,
        state: a.state ?? null,
        emoji: a.emoji?.name ?? null,
        url: a.url ?? null,
        startedAt: a.timestamps?.start ? new Date(a.timestamps.start).toISOString() : null,
    };
}

export function presenceOf(userId: string, guildId?: string) {
    return {
        status: PresenceStore.getStatus(userId, guildId) ?? "offline",
        clientStatus: PresenceStore.getClientStatus(userId) ?? {},
        activities: (PresenceStore.getActivities(userId, guildId) ?? []).map(serializeActivity),
    };
}

function scopeUserIds(p: Params): { ids: string[]; guildId?: string; } {
    const scope = p.scope ?? "friends";
    if (scope === "friends") return { ids: RelationshipStore.getFriendIDs() };
    if (scope === "guild") {
        const guildId = id(p, "guildId");
        return { ids: GuildMemberStore.getMemberIds(guildId), guildId };
    }
    if (scope === "all") return { ids: PresenceStore.getUserIds() };
    throw new GatewayError("bad_request", "scope must be friends, guild or all");
}

function stringList(p: Params, name: string, allowed: string[]): Set<string> | null {
    const v = p[name];
    if (v === undefined) return null;
    const list = Array.isArray(v) ? v : [v];
    if (!list.every(s => typeof s === "string" && allowed.includes(s)))
        throw new GatewayError("bad_request", `${name} must be one or more of ${allowed.join(", ")}`);
    return new Set(list as string[]);
}

export const presenceMethods = {
    "presence.get": (p: Params) => {
        const userId = id(p, "userId");
        return { user: serializeUser(userId), ...presenceOf(userId, id(p, "guildId", true)) };
    },

    /**
     * Find people by what they're doing. `game` matches activity names (case-insensitive substring),
     * e.g. { game: "valorant" } or { activityType: "listening", game: "spotify" }.
     */
    "presence.search": (p: Params) => {
        const { ids, guildId } = scopeUserIds(p);
        const statuses = stringList(p, "status", STATUSES);
        const types = stringList(p, "activityType", ACTIVITY_TYPES);
        const game = typeof p.game === "string" ? p.game.toLowerCase() : null;
        const limit = int(p, "limit", 1, 1000, 100);

        const results: object[] = [];
        for (const userId of ids) {
            const pres = presenceOf(userId, guildId);
            if (statuses && !statuses.has(pres.status)) continue;
            const matching = pres.activities.filter(a =>
                (!types || types.has(a.type)) && (!game || a.name?.toLowerCase().includes(game)));
            if ((game || types) && !matching.length) continue;
            if (!statuses && !game && !types && pres.status === "offline") continue; // default: online people only
            results.push({ user: serializeUser(userId), ...pres, matchingActivities: matching });
            if (results.length >= limit) break;
        }
        return { users: results, scanned: ids.length };
    },

    /** What games people are playing right now, most players first. */
    "games.list": (p: Params) => {
        const { ids, guildId } = scopeUserIds(p);
        const games = new Map<string, { name: string; applicationId: string | null; players: object[]; }>();
        for (const userId of ids) {
            for (const a of PresenceStore.getActivities(userId, guildId) ?? []) {
                if (a.type !== 0 && a.type !== 5) continue; // playing / competing
                const key = a.application_id ?? a.name.toLowerCase();
                const entry = games.get(key) ?? { name: a.name, applicationId: a.application_id ?? null, players: [] };
                entry.players.push(serializeUser(userId));
                games.set(key, entry);
            }
        }
        const list = [...games.values()].sort((a, b) => b.players.length - a.players.length);
        return { games: list.map(g => ({ ...g, playerCount: g.players.length })) };
    },

    "presence.setStatus": async (p: Params) => {
        const { status } = p;
        if (typeof status !== "string" || !["online", "idle", "dnd", "invisible"].includes(status))
            throw new GatewayError("bad_request", "status must be online, idle, dnd or invisible");
        await StatusSetting.updateSetting(status);
        return { ok: true };
    },

    /** text "" or omitted clears it. expiresInMinutes omitted = never. */
    "presence.setCustomStatus": async (p: Params) => {
        const text = p.text ?? "";
        const { emoji } = p;
        if (typeof text !== "string" || text.length > 128) throw new GatewayError("bad_request", "text must be at most 128 characters");
        if (emoji !== undefined && typeof emoji !== "string") throw new GatewayError("bad_request", "emoji must be a unicode emoji");
        const minutes = int(p, "expiresInMinutes", 1, 60 * 24 * 30, 0);
        if (!text && !emoji) {
            await CustomStatusSetting.updateSetting(undefined);
            return { ok: true, cleared: true };
        }
        await CustomStatusSetting.updateSetting({
            text,
            emojiId: "0",
            emojiName: emoji ?? "",
            expiresAtMs: minutes ? String(Date.now() + minutes * 60_000) : "0",
            createdAtMs: String(Date.now()),
        });
        return { ok: true };
    },
};
