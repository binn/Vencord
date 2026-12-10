/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run: node --test "src/userplugins/clientGateway/*.test.mjs"
import assert from "node:assert/strict";
import { test } from "node:test";

import { serializeAction } from "./serialize.ts";

const parse = action => JSON.parse(serializeAction(action));

test("plain gateway data is written in full", () => {
    const action = { type: "MESSAGE_CREATE", message: { id: "1", content: "hi", mentions: [], nested: { a: [1, 2, { b: null }] } }, optimistic: false };
    assert.deepEqual(parse(action), action);
});

test("maps, sets, dates and bigints become JSON values", () => {
    const out = parse({ type: "X", map: new Map([["a", 1]]), set: new Set([1, 2]), at: new Date(0), big: 5n });
    assert.deepEqual(out, { type: "X", map: { a: 1 }, set: [1, 2], at: "1970-01-01T00:00:00.000Z", big: "5" });
});

test("secrets are redacted by key", () => {
    assert.deepEqual(parse({ type: "LOGIN", token: "abc", user: { password: "x", name: "n" } }), { type: "LOGIN", token: "[redacted]", user: { password: "[redacted]", name: "n" } });
});

test("functions, DOM nodes, React elements, stores and events are left out", () => {
    const out = parse({
        type: "CONTEXT_MENU_OPEN",
        contextMenu: { render: () => null, target: { nodeType: 1, parentNode: {} }, config: { align: "top" } },
        element: { $$typeof: Symbol.for("react.element"), props: {} },
        store: { emitChange() { }, state: {} },
        event: { preventDefault() { }, clientX: 1 },
    });
    assert.deepEqual(out, { type: "CONTEXT_MENU_OPEN", contextMenu: { config: { align: "top" } } });
});

test("cycles are cut without losing shared references", () => {
    const shared = { id: "1" };
    const action = { type: "X", a: shared, b: shared };
    action.self = action;
    assert.deepEqual(parse(action), { type: "X", a: { id: "1" }, b: { id: "1" } });
});

test("small records are kept, deeply nested instances are not", () => {
    class Record { constructor(props) { Object.assign(this, props); } }
    const out = parse({ type: "X", channel: new Record({ id: "1", owner: new Record({ id: "2", inner: new Record({ id: "3" }) }) }) });
    assert.deepEqual(out, { type: "X", channel: { id: "1", owner: { id: "2" } } });
});

test("a huge object graph behind a class instance is cut off quickly", () => {
    class Fiber { }
    // A linked graph of 400k nodes, like a React fiber tree reached from a menu's target
    const root = new Fiber();
    let node = root;
    for (let i = 0; i < 400_000; i++) node = node.child = { index: i, data: { a: 1 } };

    const start = performance.now();
    const json = serializeAction({ type: "POPOUT_OPEN", fiber: root, id: "p" });
    const elapsed = performance.now() - start;

    assert.equal(JSON.parse(json).id, "p");
    assert.ok(json.length < 500_000, `wrote ${json.length} characters`);
    assert.ok(elapsed < 100, `took ${elapsed.toFixed(1)}ms`);
});

test("data too large to be real returns null instead of freezing", () => {
    const rows = Array.from({ length: 600_000 }, (_, i) => ({ i, o: {} }));
    assert.equal(serializeAction({ type: "X", rows }), null);
});
