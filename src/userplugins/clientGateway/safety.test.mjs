/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run: node --test "src/plugins/clientGateway/*.test.mjs"
import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_LIMITS, normalise, SpamGuard } from "./safety.ts";

const A = "100000000000000001";
const B = "100000000000000002";
const C = "100000000000000003";
const D = "100000000000000004";
const T0 = 1_700_000_000_000;

/** Sends `n` messages, `gap` ms apart, recording each one the guard allows. Returns how many got through. */
function send(g, n, action, start = T0, gap = 1000) {
    let ok = 0;
    for (let i = 0; i < n; i++) {
        const now = start + i * gap;
        if (!g.check(action(i), now)) { g.record(action(i), now); ok++; }
    }
    return ok;
}

const limits = over => () => ({ ...DEFAULT_LIMITS, ...over });

test("messages per minute across channels", () => {
    const g = new SpamGuard(limits({ messagesPerMinute: 3, messagesPerChannelPerMinute: 0 }));
    assert.equal(send(g, 5, i => ({ kind: "message", channelId: i % 2 ? A : B, content: `hi ${i}` })), 3);
    const blocked = g.check({ kind: "message", channelId: C, content: "x" }, T0 + 5000);
    assert.equal(blocked.rule, "messages");
    assert.ok(blocked.retryAfter > 0 && blocked.retryAfter <= 60);
    // A minute after the first send, one slot frees up.
    assert.equal(g.check({ kind: "message", channelId: C, content: "x" }, T0 + 60_001), null);
});

test("messages per channel per minute", () => {
    const g = new SpamGuard(limits({ messagesPerChannelPerMinute: 2 }));
    assert.equal(send(g, 4, i => ({ kind: "message", channelId: A, content: `msg ${i}` })), 2);
    assert.equal(g.check({ kind: "message", channelId: B, content: "other channel" }, T0 + 4000), null);
});

test("same text twice in a row to one channel is refused for a minute", () => {
    const g = new SpamGuard();
    const a = { kind: "message", channelId: A, content: "Hello there" };
    g.record(a, T0);
    assert.equal(g.check({ ...a, content: "  hello   THERE " }, T0 + 1000).rule, "repeat");
    assert.equal(g.check(a, T0 + 61_000), null);
});

test("duplicate text fans out to at most duplicateChannelLimit channels", () => {
    const g = new SpamGuard(limits({ duplicateChannelLimit: 3 }));
    const text = "Check out my new server, link in bio!!";
    const chans = [A, B, C, D];
    assert.equal(send(g, 4, i => ({ kind: "message", channelId: chans[i], content: text })), 3);
    assert.equal(g.check({ kind: "message", channelId: D, content: text }, T0 + 5000).rule, "duplicate");
    // Short replies are exempt: "thanks!" to many people is normal.
    const g2 = new SpamGuard(limits({ duplicateChannelLimit: 1 }));
    assert.equal(send(g2, 4, i => ({ kind: "message", channelId: chans[i], content: "thanks!" })), 4);
    // After 10 minutes the text may go out again.
    assert.equal(g.check({ kind: "message", channelId: D, content: text }, T0 + 10 * 60_000 + 1), null);
});

test("DM fan-out: distinct DM channels per hour", () => {
    const g = new SpamGuard(limits({ dmChannelsPerHour: 2, messagesPerMinute: 0 }));
    const chans = [A, B, C];
    assert.equal(send(g, 3, i => ({ kind: "message", channelId: chans[i], isDm: true, content: `hey ${i}` })), 2);
    // Messaging an existing DM again is fine; only new ones count.
    assert.equal(g.check({ kind: "message", channelId: A, isDm: true, content: "back again" }, T0 + 5000), null);
    assert.equal(g.check({ kind: "message", channelId: C, isDm: true, content: "new" }, T0 + 5000).rule, "dm_fanout");
});

test("mentions: count limit and @everyone", () => {
    const g = new SpamGuard(limits({ maxMentionsPerMessage: 2 }));
    const many = `<@${A}> <@!${B}> <@&${C}>`;
    const r = g.check({ kind: "message", channelId: A, content: many }, T0);
    assert.equal(r.rule, "mentions");
    assert.equal(r.retryAfter, 0);
    assert.equal(g.check({ kind: "message", channelId: A, content: "hey @everyone" }, T0).rule, "mentions");
    const allow = new SpamGuard(limits({ allowEveryoneMentions: true }));
    assert.equal(allow.check({ kind: "message", channelId: A, content: "hey @everyone" }, T0), null);
});

test("other kinds have their own windows", () => {
    const g = new SpamGuard(limits({ reactionsPerMinute: 2, outreachPerHour: 1, moderationPerMinute: 1, writesPerMinute: 1 }));
    assert.equal(send(g, 3, () => ({ kind: "reaction", channelId: A })), 2);
    assert.equal(send(g, 2, () => ({ kind: "outreach" }), T0, 10 * 60_000), 1);
    assert.equal(send(g, 2, () => ({ kind: "moderation" })), 1);
    assert.equal(send(g, 2, () => ({ kind: "write" })), 1);
    // Reactions don't use up message slots.
    assert.equal(g.check({ kind: "message", channelId: A, content: "fine" }, T0), null);
});

test("0 turns a limit off", () => {
    const g = new SpamGuard(limits({ messagesPerMinute: 0, messagesPerChannelPerMinute: 0 }));
    assert.equal(send(g, 50, i => ({ kind: "message", channelId: A, content: `n${i}` }), T0, 10), 50);
});

test("captcha pause blocks that kind only, for 30s", () => {
    const g = new SpamGuard();
    g.pauseAfterCaptcha("message", T0);
    const r = g.check({ kind: "message", channelId: A, content: "x" }, T0 + 1000);
    assert.equal(r.rule, "captcha_pause");
    assert.equal(r.retryAfter, 29);
    assert.equal(g.check({ kind: "reaction", channelId: A }, T0 + 1000), null);
    assert.equal(g.check({ kind: "message", channelId: A, content: "x" }, T0 + 30_001), null);
});

test("status reports usage and reset clears it", () => {
    const g = new SpamGuard();
    g.record({ kind: "message", channelId: A, isDm: true, content: "hi" }, T0);
    g.record({ kind: "reaction" }, T0);
    const s = g.status(T0 + 1000);
    assert.equal(s.used.messagesLastMinute, 1);
    assert.equal(s.used.dmChannelsLastHour, 1);
    assert.equal(s.used.reactionsLastMinute, 1);
    g.reset();
    assert.equal(g.status(T0 + 1000).used.messagesLastMinute, 0);
});

test("normalise folds case and whitespace", () => {
    assert.equal(normalise("  Hello\n\tWORLD  "), "hello world");
});
