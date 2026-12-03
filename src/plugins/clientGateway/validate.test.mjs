/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Run: node --test "src/plugins/clientGateway/*.test.mjs"
import assert from "node:assert/strict";
import { test } from "node:test";

import { bool, content, GatewayError, id, ids, int, MAX_CONTENT, oneOf, optStr, reason, str } from "./validate.ts";

const SNOWFLAKE = "123456789012345678";

/** Asserts `fn` throws a GatewayError with `code`. */
function throwsCode(fn, code) {
    assert.throws(fn, e => e instanceof GatewayError && e.code === code);
}

test("int: default, range and type", () => {
    assert.equal(int({}, "n", 1, 10, 5), 5);
    assert.equal(int({ n: 10 }, "n", 1, 10, 5), 10);
    throwsCode(() => int({ n: 11 }, "n", 1, 10, 5), "bad_request");
    throwsCode(() => int({ n: 1.5 }, "n", 1, 10, 5), "bad_request");
    throwsCode(() => int({ n: "3" }, "n", 1, 10, 5), "bad_request");
});

test("bool and str", () => {
    assert.equal(bool({}, "b", true), true);
    assert.equal(bool({ b: false }, "b", true), false);
    throwsCode(() => bool({ b: "false" }, "b", true), "bad_request");
    assert.equal(str({ s: "x" }, "s"), "x");
    throwsCode(() => str({ s: "" }, "s"), "bad_request");
    throwsCode(() => str({}, "s"), "bad_request");
});

test("id: snowflakes only; optional form", () => {
    assert.equal(id({ c: SNOWFLAKE }, "c"), SNOWFLAKE);
    assert.equal(id({}, "c", true), undefined);
    throwsCode(() => id({}, "c"), "bad_request");
    throwsCode(() => id({ c: "123" }, "c"), "bad_request");
    throwsCode(() => id({ c: "../../users/@me" }, "c"), "bad_request");
    throwsCode(() => id({ c: 1234567890123 }, "c"), "bad_request");
});

test("ids: array of snowflakes with a max", () => {
    assert.deepEqual(ids({}, "t", 5), []);
    assert.deepEqual(ids({ t: [SNOWFLAKE] }, "t", 5), [SNOWFLAKE]);
    throwsCode(() => ids({ t: [SNOWFLAKE, SNOWFLAKE] }, "t", 1), "bad_request");
    throwsCode(() => ids({ t: ["nope"] }, "t", 5), "bad_request");
});

test("oneOf, optStr, reason", () => {
    assert.equal(oneOf({}, "s", ["a", "b"], "a"), "a");
    assert.equal(oneOf({ s: "b" }, "s", ["a", "b"], "a"), "b");
    throwsCode(() => oneOf({ s: "c" }, "s", ["a", "b"], "a"), "bad_request");
    assert.equal(optStr({}, "o", 3), undefined);
    assert.equal(optStr({ o: "" }, "o", 3), "");
    throwsCode(() => optStr({ o: "abcd" }, "o", 3), "bad_request");
    throwsCode(() => reason({ reason: "x".repeat(513) }), "bad_request");
});

test("content: required, Discord's length limit gives too_long", () => {
    assert.equal(content({ content: "hi" }), "hi");
    throwsCode(() => content({}), "bad_request");
    throwsCode(() => content({ content: "x".repeat(MAX_CONTENT + 1) }), "too_long");
});

test("GatewayError carries code and data", () => {
    const e = new GatewayError("rate_limited", "slow down", { retryAfter: 3 });
    assert.equal(e.code, "rate_limited");
    assert.equal(e.message, "slow down");
    assert.deepEqual(e.data, { retryAfter: 3 });
    assert.ok(e instanceof Error);
});
