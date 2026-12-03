/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run: node --test "src/plugins/clientGateway/*.test.mjs"
import assert from "node:assert/strict";
import { test } from "node:test";

import { EventBuffer } from "./eventBuffer.ts";

const all = () => true;

test("push numbers events and builds the frame", () => {
    const b = new EventBuffer(10);
    assert.equal(b.lastSeq, 0);
    const e = b.push("mention", { id: "1" });
    assert.equal(e.seq, 1);
    assert.deepEqual(JSON.parse(e.frame), { event: "mention", seq: 1, data: { id: "1" } });
    assert.equal(b.lastSeq, 1);
});

test("since returns newer events, filtered, oldest first", () => {
    const b = new EventBuffer(10);
    b.push("a", 1);
    b.push("b", 2);
    b.push("a", 3);
    const res = b.since(1, e => e === "a");
    assert.deepEqual(res.events.map(e => e.seq), [3]);
    assert.equal(res.gap, false);
    assert.deepEqual(b.since(0, all).events.map(e => e.seq), [1, 2, 3]);
});

test("caught up: nothing to replay, no gap", () => {
    const b = new EventBuffer(10);
    b.push("a", 1);
    const res = b.since(1, all);
    assert.equal(res.events.length, 0);
    assert.equal(res.gap, false);
});

test("overflow drops the oldest and reports a gap", () => {
    const b = new EventBuffer(3);
    for (let i = 1; i <= 5; i++) b.push("a", i);
    // Held: 3, 4, 5. A client at seq 1 missed seq 2 for good.
    const res = b.since(1, all);
    assert.deepEqual(res.events.map(e => e.seq), [3, 4, 5]);
    assert.equal(res.gap, true);
    // A client at seq 2 missed nothing that was dropped.
    assert.equal(b.since(2, all).gap, false);
});

test("empty buffer: no gap for a fresh client", () => {
    const b = new EventBuffer(3);
    assert.deepEqual(b.since(0, all), { events: [], gap: false });
});
