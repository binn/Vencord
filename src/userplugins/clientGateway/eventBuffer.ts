/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * ClientGateway — a ring buffer of recent events, so a client that reconnects can ask for
 * what it missed: `events.subscribe { events, since: <last seq seen> }`.
 *
 * Every event gets a sequence number that only grows while Discord is running. If the
 * client's `since` is older than the oldest event still held, the reply says `gap: true`:
 * some events were lost and the client should re-read state (e.g. `unreads.list`).
 *
 * No Discord imports: runs under `node --test` (eventBuffer.test.mjs).
 */

export interface BufferedEvent {
    seq: number;
    event: string;
    /** The JSON frame as sent to clients, so replay doesn't serialise twice. */
    frame: string;
    /** Kept so replayed events go through the same filter as live ones. */
    data: unknown;
}

/** Narrows a subscription to some channels, servers or people. Each list is "any of"; the lists combine with "and". */
export interface EventFilter {
    channelIds?: string[];
    guildIds?: string[];
    userIds?: string[];
}

const FILTER_KEYS = ["channelIds", "guildIds", "userIds"] as const;

/** Validates a filter from a client. Returns the filter, null for "no filter", or an error message. */
export function parseFilter(raw: unknown): EventFilter | null | string {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "object" || Array.isArray(raw)) return "filter must be an object";

    const filter: EventFilter = {};
    for (const key of FILTER_KEYS) {
        const list = (raw as Record<string, unknown>)[key];
        if (list === undefined) continue;
        if (!Array.isArray(list) || list.length > 200 || !list.every(id => typeof id === "string" && /^\d{15,22}$/.test(id)))
            return `filter.${key} must be an array of at most 200 ids`;
        if (list.length) filter[key] = list;
    }
    return Object.keys(filter).length ? filter : null;
}

/**
 * Does an event's data pass the filter? The ids are read from the usual places in event data:
 * channelId, guildId, and userId / author.id / user.id. An event without the id a filter asks
 * about does not pass, so a channel filter also drops events that have no channel.
 */
export function matchesFilter(filter: EventFilter | null | undefined, data: any) {
    if (!filter) return true;
    const userId = data?.userId ?? data?.author?.id ?? data?.user?.id;
    return (!filter.channelIds || filter.channelIds.includes(data?.channelId))
        && (!filter.guildIds || filter.guildIds.includes(data?.guildId))
        && (!filter.userIds || filter.userIds.includes(userId));
}

export class EventBuffer {
    private items: BufferedEvent[] = [];
    private seq = 0;
    private capacity: number;

    constructor(capacity = 1000) {
        this.capacity = capacity;
    }

    /** The newest sequence number handed out (0 before the first event). */
    get lastSeq() {
        return this.seq;
    }

    /** Stores an event and returns its frame: `{ event, seq, data }`. */
    push(event: string, data: unknown): BufferedEvent {
        const seq = ++this.seq;
        const item = { seq, event, data, frame: JSON.stringify({ event, seq, data }) };
        this.items.push(item);
        if (this.items.length > this.capacity) this.items.shift();
        return item;
    }

    /**
     * Events after `since` that pass `wanted`, oldest first.
     * `gap` is true when events after `since` have already been dropped from the buffer.
     */
    since(since: number, wanted: (event: string, data: unknown) => boolean): { events: BufferedEvent[]; gap: boolean; } {
        const oldest = this.items[0]?.seq ?? this.seq + 1;
        const gap = since < this.seq && since + 1 < oldest;
        return { events: this.items.filter(e => e.seq > since && wanted(e.event, e.data)), gap };
    }
}
