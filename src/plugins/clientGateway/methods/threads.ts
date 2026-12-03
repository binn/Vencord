/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — threads and forums.
 *
 * A forum post is a thread whose parent is a forum (or media) channel, so the same methods
 * cover both. Listing goes through the endpoint Discord's own thread browser uses
 * (`/channels/:id/threads/search`), since the bot endpoints for active threads aren't
 * available to user accounts.
 */

import { bool, channel, content, discordError, GatewayError, id, ids, int, oneOf, Params, serializeChannel, serializeThread, str } from "@plugins/clientGateway/util";
import { RestAPI } from "@webpack/common";

import { fetchMessages } from "./messages";

/** Discord accepts only these auto-archive durations (minutes). */
const ARCHIVE_MINUTES = [60, 1440, 4320, 10080];
const SORT = ["last_message_time", "creation_time"] as const;

const isForum = (ch: any) => ch.type === 15 || ch.type === 16;

function archiveMinutes(p: Params) {
    const v = int(p, "autoArchiveMinutes", 60, 10080, 4320);
    if (!ARCHIVE_MINUTES.includes(v)) throw new GatewayError("bad_request", `autoArchiveMinutes must be one of ${ARCHIVE_MINUTES.join(", ")}`);
    return v;
}

function threadName(p: Params) {
    const name = str(p, "name").trim();
    if (!name || name.length > 100) throw new GatewayError("bad_request", "name must be 1–100 characters");
    return name;
}

export const threadMethods = {
    /**
     * Threads (or forum posts) under a channel. `archived: true` lists archived ones.
     * Paginate with `offset`; `hasMore` says whether there are more.
     */
    "threads.list": async (p: Params) => {
        const channelId = id(p, "channelId");
        channel(channelId);
        const archived = bool(p, "archived", false);
        const limit = int(p, "limit", 1, 25, 25);
        const offset = int(p, "offset", 0, 10000, 0);
        const sortBy = oneOf(p, "sortBy", SORT, "last_message_time");
        const res: any = await RestAPI.get({
            url: `/channels/${channelId}/threads/search`,
            query: { archived, sort_by: sortBy, sort_order: "desc", limit, offset },
            retries: 1,
        }).catch(discordError);
        return {
            channelId,
            threads: (res.body?.threads ?? []).map(serializeThread),
            hasMore: !!res.body?.has_more,
            total: res.body?.total_results ?? null,
        };
    },

    /** One thread with its metadata, from the client's cache. */
    "threads.get": (p: Params) => {
        const ch: any = channel(id(p, "threadId"));
        if (!ch.isThread?.()) throw new GatewayError("bad_request", "threadId is not a thread");
        return serializeThread(ch);
    },

    /**
     * Start a thread.
     *  - From a message: `{ channelId, messageId, name }`.
     *  - Standalone in a text channel: `{ channelId, name, private? }`.
     *  - Forum / media post: `{ channelId, name, content, tagIds? }` (content is the first message).
     */
    "threads.create": async (p: Params) => {
        const channelId = id(p, "channelId");
        const ch: any = channel(channelId);
        const name = threadName(p);
        const auto_archive_duration = archiveMinutes(p);
        const messageId = id(p, "messageId", true);

        let res: any;
        if (messageId) {
            res = await RestAPI.post({ url: `/channels/${channelId}/messages/${messageId}/threads`, body: { name, auto_archive_duration } }).catch(discordError);
        } else if (isForum(ch)) {
            const tagIds = ids(p, "tagIds", 5);
            const known = new Set((ch.availableTags ?? []).map((t: any) => t.id));
            const unknown = tagIds.filter(t => !known.has(t));
            if (unknown.length) throw new GatewayError("bad_request", `Unknown forum tag ids: ${unknown.join(", ")}. See forums.tags.`);
            res = await RestAPI.post({
                url: `/channels/${channelId}/threads`,
                body: { name, auto_archive_duration, applied_tags: tagIds, message: { content: content(p) } },
            }).catch(discordError);
        } else {
            const type = bool(p, "private", false) ? 12 : 11;
            res = await RestAPI.post({ url: `/channels/${channelId}/threads`, body: { name, auto_archive_duration, type } }).catch(discordError);
        }
        return serializeThread(res.body);
    },

    /** Join a thread so it shows in your sidebar and you get its notifications. */
    "threads.join": async (p: Params) => {
        await RestAPI.put({ url: `/channels/${id(p, "threadId")}/thread-members/@me` }).catch(discordError);
        return { ok: true };
    },

    "threads.leave": async (p: Params) => {
        await RestAPI.del({ url: `/channels/${id(p, "threadId")}/thread-members/@me` }).catch(discordError);
        return { ok: true };
    },

    /** Archive / unarchive (and optionally lock) a thread. Needs ownership or Manage Threads. */
    "threads.setArchived": async (p: Params) => {
        const threadId = id(p, "threadId");
        const body: Record<string, boolean> = { archived: bool(p, "archived", true) };
        if (p.locked !== undefined) body.locked = bool(p, "locked", false);
        const res: any = await RestAPI.patch({ url: `/channels/${threadId}`, body }).catch(discordError);
        return serializeThread(res.body);
    },

    /** The tags a forum offers, for `threads.create { tagIds }`. */
    "forums.tags": (p: Params) => {
        const ch: any = channel(id(p, "channelId"));
        if (!isForum(ch)) throw new GatewayError("bad_request", "channelId is not a forum or media channel");
        return {
            channel: serializeChannel(ch),
            tags: (ch.availableTags ?? []).map((t: any) => ({
                id: t.id,
                name: t.name,
                emoji: t.emojiName ?? t.emoji_name ?? null,
                moderated: !!t.moderated,
            })),
        };
    },

    /** A forum post's opening message (the post body). */
    "forums.starterMessage": async (p: Params) => {
        const threadId = id(p, "threadId");
        // The starter message of a forum post has the same id as the thread. User accounts can't
        // GET a single message, so ask for the page "around" it, like messages.get does.
        const [m] = (await fetchMessages(threadId, { around: threadId, limit: 1 })).filter(x => x.id === threadId);
        if (!m) throw new GatewayError("not_found", "The post's opening message was deleted");
        return m;
    },
};

/** Methods that change something (read-only mode blocks them). */
export const THREAD_WRITE_METHODS = new Set(["threads.create", "threads.join", "threads.leave", "threads.setArchived"]);
