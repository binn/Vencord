/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — message methods: list, get, search, send (with attachments), edit, delete,
 * pins, reactions, typing, and webhook posts (the only way to send real embeds).
 */

import { bool, channel, content, discordError, GatewayError, id, int, Native, Params, serializeMessage, setReadMarker, sleep } from "../util";
import { Settings } from "@api/Settings";
import { CloudUploadPlatform } from "@vencord/discord-types/enums";
import { findLazy } from "@webpack";
import { Constants, ReadStateStore, RestAPI, SnowflakeUtils } from "@webpack/common";

const CloudUpload: any = findLazy(m => m.prototype?.trackUploadFinished);

const MAX_ATTACHMENTS = 10;
const SUPPRESS_EMBEDS = 1 << 2;
const HAS_VALUES = ["link", "embed", "file", "image", "video", "sound", "sticker", "poll"];
const WEBHOOK_URL = /^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+$/;

const byIdAscending = (a: any, b: any) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1);

export async function fetchMessages(channelId: string, query: Record<string, string | number>) {
    const res = await RestAPI.get({ url: Constants.Endpoints.MESSAGES(channelId), query, retries: 1 }).catch(discordError);
    return (res.body as any[]).sort(byIdAscending).map(serializeMessage);
}

function emoji(p: Params) {
    const e = p.emoji;
    // Unicode emoji ("👍") or custom "name:id".
    if (typeof e !== "string" || !e || e.length > 100) throw new GatewayError("bad_request", "emoji must be a unicode emoji or name:id");
    return encodeURIComponent(e);
}

/** "https://discord.com/channels/<guild|@me>/<channel>/<message>" → ids. */
function parseMessageLink(link: string) {
    const m = link.match(/discord(?:app)?\.com\/channels\/(?:@me|\d+)\/(\d+)\/(\d+)/);
    if (!m) throw new GatewayError("bad_request", "link is not a Discord message link");
    return { channelId: m[1], messageId: m[2] };
}

// ---- attachments -----------------------------------------------------------

interface AttachmentInput { filename?: string; data?: string; path?: string; contentType?: string; spoiler?: boolean; description?: string; }

async function toFile(a: AttachmentInput, i: number): Promise<File> {
    if (!a || typeof a !== "object") throw new GatewayError("bad_request", `attachments[${i}] must be an object`);
    let bytes: Uint8Array, name = a.filename;
    if (typeof a.path === "string") {
        const res = await Native.readFile(a.path, Settings.plugins.ClientGateway?.attachmentFolder ?? "");
        if ("error" in res) throw new GatewayError("bad_request", `attachments[${i}]: ${res.error}`);
        bytes = res.data;
        name ??= res.name;
    } else if (typeof a.data === "string") {
        try {
            bytes = Uint8Array.from(atob(a.data), c => c.charCodeAt(0));
        } catch {
            throw new GatewayError("bad_request", `attachments[${i}].data is not valid base64`);
        }
    } else throw new GatewayError("bad_request", `attachments[${i}] needs data (base64) or path`);
    if (!name) throw new GatewayError("bad_request", `attachments[${i}] needs a filename`);
    if (a.spoiler && !name.startsWith("SPOILER_")) name = `SPOILER_${name}`;
    return new File([bytes as Uint8Array<ArrayBuffer>], name, { type: a.contentType ?? "application/octet-stream" });
}

/** Uploads through Discord's own uploader (the same path as dragging a file in). */
function uploadFile(channelId: string, file: File): Promise<{ filename: string; uploadedFilename: string; }> {
    return new Promise((resolve, reject) => {
        const up = new CloudUpload({ file, isThumbnail: false, platform: CloudUploadPlatform.WEB }, channelId);
        up.on("complete", () => resolve({ filename: up.filename, uploadedFilename: up.uploadedFilename }));
        up.on("error", (err: any) => {
            try { discordError(err); } catch (e) { reject(e); }
        });
        up.upload();
    });
}

// ---- send ------------------------------------------------------------------

/**
 * Sending marks the channel read. If it had unread messages, wait for Discord's own ack of
 * the sent message (it arrives with the gateway echo, possibly after the HTTP send resolves)
 * and then move the marker back so those messages stay unread.
 */
async function restoreAfterSend(channelId: string, ackId: string, mentionCount: number, sentId: string | null) {
    for (let i = 0; i < 30; i++) {
        const now = ReadStateStore.ackMessageId(channelId);
        if (now && now !== ackId && (!sentId || BigInt(now) >= BigInt(sentId))) break;
        await sleep(100);
    }
    await setReadMarker(channelId, ackId, mentionCount);
}

async function sendMessage(p: Params) {
    const channelId = id(p, "channelId");
    const replyTo = id(p, "replyToMessageId", true);
    const preserveUnread = bool(p, "preserveUnread", true);
    const suppressEmbeds = bool(p, "suppressEmbeds", false);
    const attachments = p.attachments ?? [];
    channel(channelId);

    if (p.embeds !== undefined)
        throw new GatewayError("unsupported", "Discord drops embeds sent from user accounts. Use webhooks.send with a webhook URL to post embeds.");
    if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS)
        throw new GatewayError("bad_request", `attachments must be an array of at most ${MAX_ATTACHMENTS}`);
    const text = attachments.length && (p.content === undefined || p.content === "") ? "" : content(p);

    const hadUnread = ReadStateStore.hasUnread(channelId);
    const prevAck = ReadStateStore.ackMessageId(channelId);
    const prevMentions = ReadStateStore.getMentionCount(channelId);

    // Always use the direct REST path. Discord's MessageActions outbox queue swallows
    // errors and stockpiles pending sends while the account is captcha/rate limited,
    // then flushes them all as duplicates when it unblocks — a queued retry storm.
    // REST fails fast with the real error (captcha_required / rate_limited) instead.
    const files = await Promise.all((attachments as AttachmentInput[]).map(toFile));
    const uploaded: { filename: string; uploadedFilename: string; }[] = [];
    for (const f of files) uploaded.push(await uploadFile(channelId, f));
    const res: any = await RestAPI.post({
        url: Constants.Endpoints.MESSAGES(channelId),
        body: {
            content: text,
            nonce: SnowflakeUtils.fromTimestamp(Date.now()),
            channel_id: channelId,
            type: 0,
            sticker_ids: [],
            flags: suppressEmbeds ? SUPPRESS_EMBEDS : 0,
            attachments: uploaded.map((u, i) => ({
                id: String(i),
                filename: u.filename,
                uploaded_filename: u.uploadedFilename,
                ...(typeof (attachments as AttachmentInput[])[i].description === "string" && { description: (attachments as AttachmentInput[])[i].description }),
            })),
            ...(replyTo && { message_reference: { channel_id: channelId, message_id: replyTo } }),
        },
    }).catch(discordError);
    const messageId: string | null = res?.body?.id ?? null;

    let readStateRestored = false;
    if (preserveUnread && hadUnread && prevAck) {
        await restoreAfterSend(channelId, prevAck, prevMentions, messageId);
        readStateRestored = true;
    }
    return { messageId, readStateRestored };
}

// ---- methods ---------------------------------------------------------------

export const messageMethods = {
    "messages.list": async (p: Params) => {
        const channelId = id(p, "channelId");
        const limit = int(p, "limit", 1, 100, 50);
        const anchors = (["before", "after", "around"] as const).filter(k => p[k] !== undefined);
        if (anchors.length > 1) throw new GatewayError("bad_request", "Use only one of before / after / around");
        channel(channelId);
        const query: Record<string, string | number> = { limit };
        if (anchors[0]) query[anchors[0]] = id(p, anchors[0]);
        return { channelId, messages: await fetchMessages(channelId, query) };
    },

    /** One message by channelId + messageId, or by message link. */
    "messages.get": async (p: Params) => {
        const { channelId, messageId } = typeof p.link === "string"
            ? parseMessageLink(p.link)
            : { channelId: id(p, "channelId"), messageId: id(p, "messageId") };
        const [m] = (await fetchMessages(channelId, { around: messageId, limit: 1 })).filter(x => x.id === messageId);
        if (!m) throw new GatewayError("not_found", `No message ${messageId} in ${channelId}`);
        return m;
    },

    /** Discord's search bar: one guild (optionally narrowed to a channel) or one DM. */
    "messages.search": async (p: Params) => {
        const guildId = id(p, "guildId", true);
        const channelId = id(p, "channelId", true);
        if (!guildId && !channelId) throw new GatewayError("bad_request", "Give guildId (server search) or channelId (DM or single channel)");
        const query: Record<string, string | number | boolean> = { offset: int(p, "offset", 0, 9975, 0) };
        if (typeof p.content === "string" && p.content) query.content = p.content;
        const authorId = id(p, "authorId", true);
        const mentions = id(p, "mentionsUserId", true);
        if (authorId) query.author_id = authorId;
        if (mentions) query.mentions = mentions;
        if (p.has !== undefined) {
            if (typeof p.has !== "string" || !HAS_VALUES.includes(p.has)) throw new GatewayError("bad_request", `has must be one of ${HAS_VALUES.join(", ")}`);
            query.has = p.has;
        }
        if (guildId && channelId) query.channel_id = channelId;
        if (bool(p, "oldestFirst", false)) query.sort_order = "asc";

        const url = guildId ? `/guilds/${guildId}/messages/search` : `/channels/${channelId}/messages/search`;
        const res: any = await RestAPI.get({ url, query, retries: 1 }).catch(discordError);
        if (res.status === 202) {
            // Discord is still indexing this guild/channel.
            const retryAfter = Number(res.body?.retry_after ?? 5);
            throw new GatewayError("rate_limited", `Discord is indexing this server for search; retry in ${retryAfter}s`, { retryAfter, global: false, indexing: true });
        }
        return {
            total: res.body.total_results ?? 0,
            offset: query.offset,
            messages: (res.body.messages ?? []).map((hit: any[]) => serializeMessage(hit[0])),
        };
    },

    "messages.send": sendMessage,

    "messages.edit": async (p: Params) => {
        const channelId = id(p, "channelId");
        const messageId = id(p, "messageId");
        const text = content(p);
        channel(channelId);
        const res = await RestAPI.patch({ url: Constants.Endpoints.MESSAGE(channelId, messageId), body: { content: text } }).catch(discordError);
        return serializeMessage(res.body);
    },

    "messages.delete": async (p: Params) => {
        const channelId = id(p, "channelId");
        const messageId = id(p, "messageId");
        channel(channelId);
        await RestAPI.del({ url: Constants.Endpoints.MESSAGE(channelId, messageId) }).catch(discordError);
        return { ok: true };
    },

    "pins.list": async (p: Params) => {
        const channelId = id(p, "channelId");
        channel(channelId);
        const res = await RestAPI.get({ url: `/channels/${channelId}/pins`, retries: 1 }).catch(discordError);
        return { channelId, messages: (res.body as any[]).map(serializeMessage) };
    },

    "messages.pin": async (p: Params) => {
        await RestAPI.put({ url: `/channels/${id(p, "channelId")}/pins/${id(p, "messageId")}` }).catch(discordError);
        return { ok: true };
    },

    "messages.unpin": async (p: Params) => {
        await RestAPI.del({ url: `/channels/${id(p, "channelId")}/pins/${id(p, "messageId")}` }).catch(discordError);
        return { ok: true };
    },

    /** Shows "<you> is typing…" for ~10 s. */
    "typing.start": async (p: Params) => {
        const channelId = id(p, "channelId");
        channel(channelId);
        await RestAPI.post({ url: `/channels/${channelId}/typing` }).catch(discordError);
        return { ok: true };
    },

    "reactions.add": async (p: Params) => {
        const channelId = id(p, "channelId");
        const messageId = id(p, "messageId");
        await RestAPI.put({ url: `/channels/${channelId}/messages/${messageId}/reactions/${emoji(p)}/@me` }).catch(discordError);
        return { ok: true };
    },

    "reactions.remove": async (p: Params) => {
        const channelId = id(p, "channelId");
        const messageId = id(p, "messageId");
        await RestAPI.del({ url: `/channels/${channelId}/messages/${messageId}/reactions/${emoji(p)}/@me` }).catch(discordError);
        return { ok: true };
    },

    /**
     * Post through a webhook URL (Server Settings → Integrations → Webhooks). This is how to send
     * real embeds; it posts as the webhook, not as you, and doesn't use your account.
     */
    "webhooks.send": async (p: Params) => {
        const url = typeof p.url === "string" ? p.url.trim() : "";
        if (!WEBHOOK_URL.test(url)) throw new GatewayError("bad_request", "url must be a Discord webhook URL");
        const embeds = p.embeds ?? [];
        if (!Array.isArray(embeds) || embeds.length > 10 || !embeds.every(e => e && typeof e === "object"))
            throw new GatewayError("bad_request", "embeds must be an array of at most 10 embed objects");
        const text = p.content === undefined ? "" : content(p);
        if (!text && !embeds.length) throw new GatewayError("bad_request", "Give content and/or embeds");

        const res = await fetch(`${url}?wait=true`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                content: text,
                embeds,
                ...(typeof p.username === "string" && { username: p.username }),
                ...(typeof p.avatarUrl === "string" && { avatar_url: p.avatarUrl }),
                allowed_mentions: { parse: bool(p, "allowMentions", false) ? ["users", "roles", "everyone"] : [] },
            }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) discordError({ status: res.status, body, headers: { "retry-after": res.headers.get("retry-after") } });
        return { messageId: body.id ?? null, channelId: body.channel_id ?? null };
    },
};
