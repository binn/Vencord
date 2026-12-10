/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run: node --test "src/plugins/clientGateway/*.test.mjs"
import assert from "node:assert/strict";
import { test } from "node:test";

import { EventBuffer, matchesFilter, parseFilter } from "./eventBuffer.ts";

const CHANNEL = "111111111111111111", OTHER = "222222222222222222", USER = "333333333333333333";

test("parseFilter accepts id lists and rejects anything else", () => {
    assert.deepEqual(parseFilter({ channelIds: [CHANNEL] }), { channelIds: [CHANNEL] });
    assert.equal(parseFilter(undefined), null);
    assert.equal(parseFilter({ channelIds: [] }), null);
    assert.equal(typeof parseFilter({ channelIds: ["nope"] }), "string");
    assert.equal(typeof parseFilter([]), "string");
});

test("matchesFilter reads ids from event data and combines lists with and", () => {
    const message = { channelId: CHANNEL, guildId: null, author: { id: USER } };
    assert.equal(matchesFilter(null, message), true);
    assert.equal(matchesFilter({ channelIds: [CHANNEL] }, message), true);
    assert.equal(matchesFilter({ channelIds: [OTHER] }, message), false);
    assert.equal(matchesFilter({ channelIds: [CHANNEL], userIds: [USER] }, message), true);
    assert.equal(matchesFilter({ channelIds: [CHANNEL], userIds: [OTHER] }, message), false);
    // An event with no channel can't pass a channel filter
    assert.equal(matchesFilter({ channelIds: [CHANNEL] }, { userId: USER }), false);
});

test("since passes event data to the filter", () => {
    const b = new EventBuffer();
    b.push("message.create", { channelId: CHANNEL });
    b.push("message.create", { channelId: OTHER });
    const res = b.since(0, (_event, data) => matchesFilter({ channelIds: [CHANNEL] }, data));
    assert.deepEqual(res.events.map(e => e.seq), [1]);
});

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
