/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — turns Discord's internal Flux events into protocol events.
 *
 * Discord dispatches every gateway event through FluxDispatcher; we subscribe to the few we
 * expose and serialize them into stable shapes. Only events some client is subscribed to
 * cross IPC to native.ts (a busy account sees many per second), which is what `wanted` tracks.
 */

import { ChannelStore, FluxDispatcher, GuildMemberStore, UserStore } from "@webpack/common";

import { serializeActivity } from "./methods/presence";
import { serializeMessage, serializeThread, serializeUser } from "./util";

/** Noisy events must be subscribed to by name; "*" doesn't include them. */
const NOISY = new Set(["presence.update", "typing.start", "voice.speaking"]);

export const EVENT_NAMES = [
    "message.create", "message.update", "message.delete", "mention",
    "reaction.add", "reaction.remove",
    "relationship.add", "relationship.remove",
    "presence.update", "typing.start",
    "dm.message", "reply",
    "voice.update", "voice.speaking", "thread.create",
    // emitted from index.ts when a call hits them
    "rate_limited", "captcha.required", "spam_guard.blocked",
] as const;

const RELATIONSHIP_TYPES: Record<number, string> = { 1: "friend", 2: "blocked", 3: "incoming_request", 4: "outgoing_request" };

let wanted = new Set<string>();
let emit: (event: string, data: unknown) => void = () => { };

const want = (e: string) => wanted.has(e) || (wanted.has("*") && !NOISY.has(e));

export function setWantedEvents(events: string[]) {
    wanted = new Set(events);
}

/** Would Discord count this message toward your mentions / Inbox? */
function isMention(m: any) {
    const me = UserStore.getCurrentUser()?.id;
    if (!me || m.author?.id === me) return false;
    if (m.mentions?.some((u: any) => u.id === me) || m.mention_everyone) return true;
    const ch: any = ChannelStore.getChannel(m.channel_id);
    if (ch?.isPrivate?.()) return true; // every DM message notifies
    const guildId = m.guild_id ?? ch?.guild_id;
    const roles: string[] = guildId ? GuildMemberStore.getMember(guildId, me)?.roles ?? [] : [];
    return !!m.mention_roles?.some((r: string) => roles.includes(r));
}

/** When each DM last had a message, as far as this session saw. Lets `dm.message` say how long it was quiet. */
const lastDmMessageAt = new Map<string, number>();

/** Minutes since the previous message in this DM, or null if this session hasn't seen one. */
function quietMinutes(channelId: string, timestamp: string) {
    const now = Date.parse(timestamp) || Date.now();
    const previous = lastDmMessageAt.get(channelId);
    lastDmMessageAt.set(channelId, now);
    return previous === undefined ? null : Math.round((now - previous) / 60_000);
}

const emoji = (e: any) => (e?.id ? `${e.name}:${e.id}` : e?.name ?? null);

const handlers: Record<string, (action: any) => void> = {
    MESSAGE_CREATE(a) {
        if (a.optimistic || !a.message) return;
        if (want("message.create")) emit("message.create", serializeMessage(a.message));
        if (want("mention") && isMention(a.message)) emit("mention", serializeMessage(a.message));

        const me = UserStore.getCurrentUser()?.id;
        const channel: any = ChannelStore.getChannel(a.message.channel_id);
        if (channel?.isPrivate?.()) {
            // Tracked for your own messages too, so a reply right after yours isn't "quiet"
            const quiet = quietMinutes(channel.id, a.message.timestamp);
            if (want("dm.message") && a.message.author?.id !== me)
                emit("dm.message", { ...serializeMessage(a.message), isGroup: channel.type === 3, quietMinutes: quiet });
        }
        if (want("reply") && a.message.author?.id !== me && a.message.referenced_message?.author?.id === me)
            emit("reply", { ...serializeMessage(a.message), repliedTo: serializeMessage(a.message.referenced_message) });
    },
    MESSAGE_UPDATE(a) {
        if (want("message.update") && a.message?.id) emit("message.update", serializeMessage(a.message));
    },
    MESSAGE_DELETE(a) {
        if (want("message.delete")) emit("message.delete", { id: a.id, channelId: a.channelId, guildId: a.guildId ?? null });
    },
    MESSAGE_REACTION_ADD(a) {
        if (want("reaction.add")) emit("reaction.add", { channelId: a.channelId, messageId: a.messageId, userId: a.userId, emoji: emoji(a.emoji), isSelf: a.userId === UserStore.getCurrentUser()?.id });
    },
    MESSAGE_REACTION_REMOVE(a) {
        if (want("reaction.remove")) emit("reaction.remove", { channelId: a.channelId, messageId: a.messageId, userId: a.userId, emoji: emoji(a.emoji) });
    },
    RELATIONSHIP_ADD(a) {
        const r = a.relationship;
        if (want("relationship.add") && r) emit("relationship.add", { user: serializeUser(r.id), type: RELATIONSHIP_TYPES[r.type] ?? "other" });
    },
    RELATIONSHIP_REMOVE(a) {
        const r = a.relationship;
        if (want("relationship.remove") && r) emit("relationship.remove", { userId: r.id, type: RELATIONSHIP_TYPES[r.type] ?? "other" });
    },
    PRESENCE_UPDATES(a) {
        if (!want("presence.update")) return;
        for (const u of a.updates ?? []) {
            emit("presence.update", {
                userId: u.user?.id,
                guildId: u.guildId ?? null,
                status: u.status,
                activities: (u.activities ?? []).map(serializeActivity),
            });
        }
    },
    /** Someone joined, left, moved, muted or deafened in a voice channel or call you can see. */
    VOICE_STATE_UPDATES(a) {
        if (!want("voice.update")) return;
        for (const vs of a.voiceStates ?? []) {
            emit("voice.update", {
                userId: vs.userId,
                guildId: vs.guildId ?? null,
                channelId: vs.channelId ?? null,
                previousChannelId: vs.oldChannelId ?? null,
                selfMute: !!vs.selfMute,
                selfDeaf: !!vs.selfDeaf,
                streaming: !!vs.selfStream,
            });
        }
    },
    /** Someone in your current call started or stopped talking. */
    SPEAKING(a) {
        if (want("voice.speaking") && a.context === "default" && a.userId) emit("voice.speaking", { userId: a.userId, speaking: !!a.speakingFlags });
    },
    /** A new thread or forum post. `isNewlyCreated` filters out threads that were merely loaded. */
    THREAD_CREATE(a) {
        if (want("thread.create") && a.channel && a.isNewlyCreated !== false) emit("thread.create", serializeThread(a.channel));
    },
    TYPING_START(a) {
        if (want("typing.start")) emit("typing.start", { channelId: a.channelId, userId: a.userId });
    },
};

export function startEvents(emitter: typeof emit) {
    emit = emitter;
    for (const [type, fn] of Object.entries(handlers)) FluxDispatcher.subscribe(type as any, fn);
}

export function stopEvents() {
    for (const [type, fn] of Object.entries(handlers)) FluxDispatcher.unsubscribe(type as any, fn);
    wanted = new Set();
}
