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
        const item = { seq, event, frame: JSON.stringify({ event, seq, data }) };
        this.items.push(item);
        if (this.items.length > this.capacity) this.items.shift();
        return item;
    }

    /**
     * Events after `since` that pass `wanted`, oldest first.
     * `gap` is true when events after `since` have already been dropped from the buffer.
     */
    since(since: number, wanted: (event: string) => boolean): { events: BufferedEvent[]; gap: boolean; } {
        const oldest = this.items[0]?.seq ?? this.seq + 1;
        const gap = since < this.seq && since + 1 < oldest;
        return { events: this.items.filter(e => e.seq > since && wanted(e.event)), gap };
    }
}
